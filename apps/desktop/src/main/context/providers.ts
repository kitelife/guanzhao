/**
 * 内置 ContextProvider（M4 插件化架构）—— 每个 provider 独立决定"贡献哪些上下文段落"，
 * ContextBuilder 只负责调度、排序与预算裁剪。
 *
 * 新增上下文来源 = 实现 ContextProvider 并注册到 createBuiltinProviders()，
 * 无需改动 Orchestrator；设置页按 id 启停。
 */
import type { AskScope, CodeNote, SymbolNode, TextDocument } from "@guanzhao/protocol";
import { buildRepoMap, type IndexService, type SearchHit } from "@guanzhao/indexer";
import type { WorkspaceService } from "../workspace";
import type { NotesStore } from "../notes-store";

export interface ContextBuildContext {
  scope: AskScope;
  question: string;
  workspace: WorkspaceService;
  index: IndexService | null;
  notes: NotesStore;
  /** 单次构建内按路径缓存（避免 provider 重复读盘/解析） */
  readDoc(relPath: string): Promise<{ doc: TextDocument; version: number }>;
  symbolsOf(relPath: string): Promise<SymbolNode[]>;
}

export interface ContextSection {
  /** 稳定 id（provider-id + 局部 key），便于调试与测试 */
  id: string;
  /** Markdown 二级标题；省略表示无标题 */
  title?: string;
  content: string;
  /** 高者优先保留（预算裁剪从低到高丢弃） */
  priority: number;
}

export interface ContextProvider {
  id: string;
  displayName: string;
  description: string;
  supports(scope: AskScope): boolean;
  provide(ctx: ContextBuildContext): Promise<ContextSection[]>;
}

const isScoped = (scope: AskScope): scope is Exclude<AskScope, { type: "project" }> =>
  scope.type !== "project";

// ---------------------------------------------------------------- 代码目标

const scopeCodeProvider: ContextProvider = {
  id: "scope-code",
  displayName: "目标代码",
  description: "按作用域取目标文件/代码块/类/函数的完整代码，并附带所属符号签名。",
  supports: isScoped,
  async provide(ctx) {
    if (!isScoped(ctx.scope)) return [];
    const scope = ctx.scope;
    const { doc } = await ctx.readDoc(scope.path);
    const lines = lineCount(doc.text);

    if (scope.type === "file") {
      return [
        {
          id: "scope:file",
          title: `目标文件 \`${scope.path}\``,
          content: codeBlock(scope.path, doc.text, 0, lines),
          priority: 100,
        },
      ];
    }

    if (scope.type === "block") {
      const symbols = await ctx.symbolsOf(scope.path);
      const enclosing = findEnclosing(symbols, scope.range.start);
      const title = enclosing
        ? `目标代码块（位于 ${enclosing.kind} \`${enclosing.signature}\` 内）`
        : "目标代码块";
      const sections: ContextSection[] = [
        {
          id: "scope:block",
          title,
          content: codeBlock(scope.path, doc.text, scope.range.start.line, scope.range.end.line),
          priority: 100,
        },
      ];
      if (enclosing) {
        sections.push({
          id: "scope:block-enclosing",
          title: "所属符号签名",
          content: fenced(enclosing.signature),
          priority: 70,
        });
      }
      return sections;
    }

    const symbols = await ctx.symbolsOf(scope.path);
    const sym = findById(symbols, scope.symbolId);
    if (!sym) {
      return [
        {
          id: "scope:fallback",
          title: "目标代码（未找到符号，回退为整个文件）",
          content: codeBlock(scope.path, doc.text, 0, lines),
          priority: 100,
        },
      ];
    }
    return [
      {
        id: "scope:symbol",
        title: `${scope.type === "class" ? "目标类/结构" : "目标函数"}：\`${sym.signature}\``,
        content: codeBlock(scope.path, doc.text, sym.fullRange.start.line, sym.fullRange.end.line),
        priority: 100,
      },
    ];
  },
};

// ---------------------------------------------------------------- 结构关系

const structureProvider: ContextProvider = {
  id: "symbol-structure",
  displayName: "符号结构",
  description: "函数提问时补充所属类签名与同类其他方法签名，帮助理解调用关系。",
  supports: (scope) => scope.type === "function",
  async provide(ctx) {
    if (ctx.scope.type !== "function") return [];
    const symbols = await ctx.symbolsOf(ctx.scope.path);
    const sym = findById(symbols, ctx.scope.symbolId);
    if (!sym) return [];
    const parent = findParentClass(symbols, sym.id);
    if (!parent) return [];
    const sections: ContextSection[] = [
      {
        id: "structure:parent",
        title: "所属类签名",
        content: fenced(parent.signature),
        priority: 80,
      },
    ];
    const siblings = parent.children
      .filter((c) => c.id !== sym.id && (c.kind === "method" || c.kind === "function"))
      .slice(0, 12)
      .map((c) => `- \`${c.signature}\``)
      .join("\n");
    if (siblings) {
      sections.push({
        id: "structure:siblings",
        title: "同类其他方法（仅签名）",
        content: siblings,
        priority: 60,
      });
    }
    return sections;
  },
};

// ---------------------------------------------------------------- Repo Map

const repoMapProvider: ContextProvider = {
  id: "repo-map",
  displayName: "Repo Map",
  description: "项目级提问时提供签名级项目结构摘要（PageRank + 查询聚焦排序）。",
  supports: (scope) => scope.type === "project",
  async provide(ctx) {
    if (!ctx.index) return [];
    const map = buildRepoMap(ctx.index, { budget: 4000, focusQuery: ctx.question });
    return [{ id: "repomap", content: `\`\`\`text\n${map}\n\`\`\``, priority: 100 }];
  },
};

// ---------------------------------------------------------------- 项目文件树（索引未就绪降级）

const projectFilesProvider: ContextProvider = {
  id: "project-files",
  displayName: "项目文件树",
  description: "索引尚未就绪时的项目级降级上下文：文件列表摘要。",
  supports: (scope) => scope.type === "project",
  async provide(ctx) {
    if (ctx.index) return []; // 有索引时由 repo-map + retrieval 承担
    const files = await collectFiles(ctx.workspace, ".", 0, 400);
    return [
      {
        id: "project-files",
        title: "项目结构（文件列表摘要）",
        content: `\`\`\`\n${files.join("\n")}\n\`\`\`\n\n> 索引尚未就绪，暂无 Repo Map 与语义检索结果。`,
        priority: 80,
      },
    ];
  },
};

async function collectFiles(
  workspace: WorkspaceService,
  relPath: string,
  depth: number,
  cap: number,
): Promise<string[]> {
  if (depth > 4 || cap <= 0) return [];
  const nodes = await workspace.getTree(relPath || ".", 1);
  const out: string[] = [];
  let budget = cap;
  for (const n of nodes) {
    if (budget <= 0) break;
    if (n.kind === "directory") {
      out.push(`${"  ".repeat(depth)}${n.name}/`);
      const sub = await collectFiles(workspace, n.path, depth + 1, budget - 1);
      budget -= sub.length;
      out.push(...sub);
    } else {
      out.push(`${"  ".repeat(depth)}${n.name}`);
      budget -= 1;
    }
  }
  return out;
}

// ---------------------------------------------------------------- 混合检索

const retrievalProvider: ContextProvider = {
  id: "retrieval",
  displayName: "混合检索",
  description: "用问题做 BM25 + 符号名混合检索，补充目标之外的相关代码片段。",
  supports: () => true,
  async provide(ctx) {
    if (!ctx.index) return [];
    const project = ctx.scope.type === "project";
    const targetPath = isScoped(ctx.scope) ? ctx.scope.path : null;
    const hits = (await ctx.index.searchAsync(ctx.question, project ? 5 : 3)).filter(
      (h) => project || h.path !== targetPath,
    );
    if (hits.length === 0) return [];
    return [
      {
        id: "retrieval",
        title: project ? "与问题相关的代码片段（混合检索）" : "问题相关的其他代码片段（混合检索）",
        content: formatHits(hits),
        priority: 70,
      },
    ];
  },
};

// ---------------------------------------------------------------- 笔记

const notesProvider: ContextProvider = {
  id: "notes",
  displayName: "阅读笔记",
  description: "注入与当前作用域相关（或项目内最近）的笔记/标注，延续团队阅读沉淀。",
  supports: () => true,
  async provide(ctx) {
    const notes = await pickNotes(ctx);
    if (notes.length === 0) return [];
    const body = notes
      .map((n) => {
        const loc = n.anchor
          ? `[\`${n.anchor.path}:${n.anchor.startLine + 1}-${n.anchor.endLine + 1}\`]`
          : "〔项目级〕";
        const tags = n.tags.length > 0 ? ` ${n.tags.map((t) => `#${t}`).join(" ")}` : "";
        const text = truncateText(n.body.trim(), 600).replace(/\n/g, "\n  ");
        return `- **${n.title}** ${loc} · ${formatDate(n.updatedAt)}${tags}\n  ${text || "（无正文）"}`;
      })
      .join("\n");
    return [{ id: "notes", title: "相关阅读笔记", content: body, priority: 65 }];
  },
};

async function pickNotes(ctx: ContextBuildContext): Promise<CodeNote[]> {
  const scope = ctx.scope;
  if (scope.type === "project") return ctx.notes.list().slice(0, 8);
  if (scope.type === "file") return ctx.notes.list(scope.path).slice(0, 8);
  if (scope.type === "block") {
    return ctx.notes
      .notesForRange(scope.path, scope.range.start.line, scope.range.end.line)
      .slice(0, 8);
  }
  const symbols = await ctx.symbolsOf(scope.path);
  const sym = findById(symbols, scope.symbolId);
  if (!sym) return [];
  return ctx.notes
    .notesForRange(scope.path, sym.fullRange.start.line, sym.fullRange.end.line)
    .slice(0, 8);
}

// ---------------------------------------------------------------- 注册表

export function createBuiltinProviders(): ContextProvider[] {
  return [
    scopeCodeProvider,
    structureProvider,
    repoMapProvider,
    projectFilesProvider,
    retrievalProvider,
    notesProvider,
  ];
}

// ---------------------------------------------------------------- 工具

function lineCount(text: string): number {
  return Math.max(0, text.split("\n").length - 1);
}

function codeBlock(path: string, text: string, startLine: number, endLine: number): string {
  const lines = text.split("\n");
  const end = Math.min(endLine, lines.length - 1);
  const slice = lines.slice(startLine, end + 1).join("\n");
  return `### [${path}:${startLine + 1}-${end + 1}]\n\n\`\`\`\n${slice}\n\`\`\``;
}

function fenced(code: string): string {
  return `\`\`\`\n${code}\n\`\`\``;
}

function formatHits(hits: SearchHit[]): string {
  return hits
    .map(
      (h) =>
        `### [${h.path}:${h.startLine + 1}-${h.endLine + 1}]${h.name ? ` ${h.name}` : ""}\n\`\`\`\n${h.snippet}\n\`\`\``,
    )
    .join("\n\n");
}

function findById(nodes: SymbolNode[], id: string): SymbolNode | null {
  for (const n of nodes) {
    if (n.id === id) return n;
    const inner = findById(n.children, id);
    if (inner) return inner;
  }
  return null;
}

function findEnclosing(nodes: SymbolNode[], pos: { line: number; column: number }): SymbolNode | null {
  let best: SymbolNode | null = null;
  const visit = (list: SymbolNode[]) => {
    for (const s of list) {
      const { start, end } = s.fullRange;
      const after = pos.line > start.line || (pos.line === start.line && pos.column >= start.column);
      const before = pos.line < end.line || (pos.line === end.line && pos.column <= end.column);
      if (after && before) {
        best = s;
        visit(s.children);
      }
    }
  };
  visit(nodes);
  return best;
}

function findParentClass(nodes: SymbolNode[], id: string): SymbolNode | null {
  for (const s of nodes) {
    if (s.children.some((c) => c.id === id)) {
      return s.kind === "class" || s.kind === "interface" || s.kind === "struct" ? s : null;
    }
    const inner = findParentClass(s.children, id);
    if (inner) return inner;
  }
  return null;
}

function truncateText(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}…`;
}

function formatDate(ms: number): string {
  return new Date(ms).toLocaleDateString("zh-CN");
}
