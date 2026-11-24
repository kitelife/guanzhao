/**
 * ContextBuilder —— 把提问作用域变成 LLM 上下文（设计文档 5.6，核心模块）。
 * 裁剪策略：超预算时从低优先级截断，且显式标注省略，不允许无声丢弃。
 */
import type { AskScope, SymbolNode, TextDocument } from "@guanzhao/protocol";
import { estimateTokens, truncateToBudget } from "@guanzhao/shared";
import { TreeSitterService } from "@guanzhao/treesitter";
import { buildRepoMap, type IndexService } from "@guanzhao/indexer";
import type { WorkspaceService } from "./workspace";

/** 回答空间预留后，上下文总预算（按模型窗口动态化的简化版） */
const CONTEXT_BUDGET = 24_000;

export const SYSTEM_PROMPT = `你是一位资深的代码阅读助手，帮助用户理解一个陌生代码库。
回答规范：
1. 结论先行，必要时给出代码依据；不确定时明确说"不确定"，不要编造。
2. 引用代码时使用 [相对路径:起始行-结束行] 格式（例如 [src/main.ts:10-25]），便于用户点击跳转；只引用上下文中真实存在的代码。
3. 用用户提问的语言回答（默认中文）。
4. 上下文段可能被截断并标注"省略 N 行"，此时基于已有信息作答并说明。`;

export interface BuiltContext {
  /** 完整 prompt（系统提示由 pi 提示模板承载，此处为用户消息体） */
  message: string;
  tokenEstimate: number;
}

export class ContextBuilder {
  private index: IndexService | null = null;

  constructor(private workspace: WorkspaceService) {}

  /** 索引就绪后注入（可为 null：降级为纯 tree-sitter 路径） */
  attachIndex(index: IndexService | null): void {
    this.index = index;
  }

  async build(scope: AskScope, question: string): Promise<BuiltContext> {
    // M1 以内联方式携带回答规范；M2 迁移为 pi 提示模板（设计文档 5.7）
    const parts: string[] = [`## 回答规范（请严格遵守）\n\n${SYSTEM_PROMPT}`];
    if (scope.type === "project") {
      parts.push(...(await this.projectContext(question)));
    } else {
      parts.push(...(await this.scopedContext(scope, question)));
    }
    parts.push(`## 用户问题\n\n${question}`);
    const body = parts.join("\n\n");
    return {
      message: body,
      tokenEstimate: estimateTokens(SYSTEM_PROMPT) + estimateTokens(body),
    };
  }

  private async scopedContext(
    scope: Exclude<AskScope, { type: "project" }>,
    question: string,
  ): Promise<string[]> {
    const doc = await this.workspace.readFile(scope.path);
    const version = await this.workspace.fileVersion(scope.path);
    const out: string[] = [];

    if (scope.type === "file") {
      out.push(this.codeBlock(scope.path, doc.text, 0, this.lineCount(doc.text)));
      return this.budgeted(out);
    }

    if (scope.type === "block") {
      const { start, end } = scope.range;
      const enclosing = await TreeSitterService.symbolAtPosition(
        scope.path,
        doc.text,
        version,
        start,
      );
      const header = enclosing
        ? `（位于 ${enclosing.kind} \`${enclosing.signature}\` 内）`
        : "";
      out.push(`## 目标代码块 ${header}`);
      out.push(this.codeBlock(scope.path, doc.text, start.line, end.line));
      if (enclosing) {
        out.push(`## 所属符号签名\n\n\`\`\`\n${enclosing.signature}\n\`\`\``);
      }
      return this.budgeted(out);
    }

    // class / function：按 symbolId 取符号全文
    const symbols = await TreeSitterService.getSymbols(scope.path, doc.text, version);
    const sym = TreeSitterService.findById(symbols, scope.symbolId);
    if (!sym) {
      out.push(`## 目标代码\n\n（未找到符号 ${scope.symbolId}，以下为整个文件）`);
      out.push(this.codeBlock(scope.path, doc.text, 0, this.lineCount(doc.text)));
      return this.budgeted(out);
    }

    const kindLabel = scope.type === "class" ? "目标类/结构" : "目标函数";
    out.push(`## ${kindLabel}：\`${sym.signature}\``);
    out.push(this.codeBlock(scope.path, doc.text, sym.fullRange.start.line, sym.fullRange.end.line));

    if (scope.type === "function") {
      const parentClass = this.findParentClass(symbols, sym.id);
      if (parentClass) {
        out.push(`## 所属类签名\n\n\`\`\`\n${parentClass.signature}\n\`\`\``);
        const siblings = parentClass.children
          .filter((c) => c.id !== sym.id && (c.kind === "method" || c.kind === "function"))
          .slice(0, 12)
          .map((c) => `- \`${c.signature}\``)
          .join("\n");
        if (siblings) out.push(`## 同类其他方法（仅签名）\n\n${siblings}`);
      }
    }
    // 混合检索补充其他文件的相关片段（目标文件之外）
    if (this.index) {
      const hits = this.index.search(question, 3).filter((h) => h.path !== scope.path);
      if (hits.length > 0) {
        const snippets = hits
          .map(
            (h) =>
              `### [${h.path}:${h.startLine + 1}-${h.endLine + 1}]${h.name ? ` ${h.name}` : ""}\n\`\`\`\n${h.snippet}\n\`\`\``,
          )
          .join("\n\n");
        out.push(`## 问题相关的其他代码片段（混合检索）\n\n${snippets}`);
      }
    }
    return this.budgeted(out);
  }

  /** 项目级：Repo Map + 混合检索（设计文档 5.5/5.6；无索引时降级为文件树摘要） */
  private async projectContext(question: string): Promise<string[]> {
    if (this.index) {
      const out: string[] = [];
      out.push("```text\n" + buildRepoMap(this.index, { budget: 4000, focusQuery: question }) + "\n```");
      const hits = this.index.search(question, 5);
      if (hits.length > 0) {
        const snippets = hits
          .map(
            (h) =>
              `### [${h.path}:${h.startLine + 1}-${h.endLine + 1}]${h.name ? ` ${h.name}` : ""}\n\`\`\`\n${h.snippet}\n\`\`\``,
          )
          .join("\n\n");
        out.push(`## 与问题相关的代码片段（混合检索）\n\n${snippets}`);
      }
      return this.budgeted(out);
    }
    const files = await this.collectFiles(".", 0, 400);
    return [
      "## 项目结构（文件列表摘要）",
      "```",
      files.join("\n"),
      "```",
      "> 索引尚未就绪，暂无 Repo Map 与语义检索结果。",
    ];
  }

  private async collectFiles(relPath: string, depth: number, cap: number): Promise<string[]> {
    if (depth > 4 || cap <= 0) return [];
    const nodes = await this.workspace.getTree(relPath || ".", 1);
    const out: string[] = [];
    let budget = cap;
    for (const n of nodes) {
      if (budget <= 0) break;
      if (n.kind === "directory") {
        out.push(`${"  ".repeat(depth)}${n.name}/`);
        const sub = await this.collectFiles(n.path, depth + 1, budget - 1);
        budget -= sub.length;
        out.push(...sub);
      } else {
        out.push(`${"  ".repeat(depth)}${n.name}`);
        budget -= 1;
      }
    }
    return out;
  }

  private codeBlock(path: string, text: string, startLine: number, endLine: number): string {
    const lines = text.split("\n");
    const slice = lines.slice(startLine, endLine + 1).join("\n");
    return `### [${path}:${startLine + 1}-${Math.min(endLine + 1, lines.length)}]\n\n\`\`\`\n${slice}\n\`\`\``;
  }

  private lineCount(text: string): number {
    return Math.max(0, text.split("\n").length - 1);
  }

  private budgeted(parts: string[]): string[] {
    const joined = parts.join("\n\n");
    const total = estimateTokens(joined);
    if (total <= CONTEXT_BUDGET) return parts;
    // 低优先级在前的数组顺序即优先级从高到低；从尾部截
    const kept: string[] = [];
    let used = 0;
    for (const p of parts) {
      const cost = estimateTokens(p);
      if (used + cost > CONTEXT_BUDGET) {
        kept.push(`> …上下文超预算，已省略部分段落（共约 ${total} tokens，预算 ${CONTEXT_BUDGET}）…`);
        break;
      }
      used += cost;
      kept.push(p);
    }
    return kept;
  }

  private findParentClass(symbols: SymbolNode[], id: string): SymbolNode | null {
    for (const s of symbols) {
      if (s.children.some((c) => c.id === id)) {
        return s.kind === "class" || s.kind === "interface" || s.kind === "struct" ? s : null;
      }
      const inner = this.findParentClass(s.children, id);
      if (inner) return inner;
    }
    return null;
  }
}

export type { TextDocument };
