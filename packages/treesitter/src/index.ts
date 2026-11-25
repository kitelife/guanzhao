/**
 * TreeSitterService —— 语言无关的语法结构提取（设计文档 5.2）。
 *
 * 说明：符号提取采用"节点类型分类表 + 泛化遍历"而非逐语言 Query DSL，
 * 对 M1 覆盖面/维护成本更优；Query DSL 精化留待 M2 按语言补充。
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { Parser, Language, type Node as SyntaxNode } from "web-tree-sitter";
import { languageByPath, type LanguageEntry } from "@guanzhao/lang-registry";
import type { Position, Range, SymbolKind, SymbolNode } from "@guanzhao/protocol";
import { symbolId } from "@guanzhao/shared";

// 同上：避免与打包器注入的顶层 require 冲突，使用独立命名
const nodeRequire = createRequire(import.meta.url);

/** 节点类型 → 符号类别（跨语言共用，按需扩充） */
const NODE_KINDS: Record<string, SymbolKind> = {
  // class 类
  class_declaration: "class",
  class_definition: "class",
  class_specifier: "class",
  class: "class",
  impl_item: "class", // Rust impl 块按类对待
  // interface/trait
  interface_declaration: "interface",
  trait_item: "interface",
  trait_specifier: "interface",
  // struct
  struct_item: "struct",
  struct_specifier: "struct",
  // enum
  enum_item: "enum",
  enum_declaration: "enum",
  enum_specifier: "enum",
  // function/method
  function_declaration: "function",
  function_definition: "function",
  function_item: "function",
  generator_function_declaration: "function",
  method_definition: "method",
  method_declaration: "method",
  constructor_declaration: "method",
};

const CLASS_LIKE: ReadonlySet<string> = new Set([
  "class",
  "interface",
  "struct",
  "enum",
]);

export interface ParseResult {
  language: string;
  symbols: SymbolNode[];
}

interface LoadedLang {
  entry: LanguageEntry | undefined;
  language: Language;
}

let parserReady: Promise<void> | null = null;
const langCache = new Map<string, Promise<LoadedLang>>();
const warnedGrammars = new Set<string>();
const parseCache = new Map<string, { version: number; symbols: SymbolNode[] }>();

function initParser(): Promise<void> {
  if (!parserReady) parserReady = Parser.init();
  return parserReady;
}

/**
 * 定位 tree-sitter-wasms 的 out/ 目录。
 *
 * 该包是 `@guanzhao/treesitter` 的依赖；我们把它打进主进程 bundle 后，
 * 解析根变成了 bundle 所在目录（dev: out/main，打包: app.asar/out/main），
 * 单靠 `require.resolve` 在未把它声明为桌面端直接依赖时会失败。这里按优先级尝试：
 * 1. require.resolve（声明为直接依赖 / 打包后 app.asar/node_modules 均可）；
 * 2. 从 bundle 目录逐级向上查 node_modules 与 pnpm 虚拟存储
 *    （dev 命中 apps/desktop/node_modules 或 repo 根 .pnpm；打包命中 app.asar/node_modules）。
 * 全部失败时抛错，由 parse() 捕获并降级为"无符号"索引。
 */
let wasmDirCache: string | null = null;

/** 从 bundle 所在目录向上找 node_modules（dev 在 apps/desktop，打包在 app.asar 根） */
function findWasmDir(): string {
  if (wasmDirCache) return wasmDirCache;
  const candidates: string[] = [];
  const seen = new Set<string>();
  const push = (dir: string) => {
    if (seen.has(dir)) return;
    seen.add(dir);
    candidates.push(dir);
  };

  // 1) 正常解析（apps/desktop 声明了依赖、或打包后 app.asar/node_modules 内）
  try {
    push(path.join(path.dirname(nodeRequire.resolve("tree-sitter-wasms/package.json")), "out"));
  } catch {
    /* 未声明为桌面端依赖时继续路径推断 */
  }

  // 2) 从 bundle 目录逐级向上找 node_modules/tree-sitter-wasms/out
  //    以及 pnpm 虚拟存储 node_modules/.pnpm/tree-sitter-wasms@<ver>/node_modules/...
  let dir = import.meta.dirname;
  for (let depth = 0; depth < 6; depth++) {
    push(path.join(dir, "node_modules/tree-sitter-wasms/out"));
    try {
      const pnpmStore = path.join(dir, "node_modules/.pnpm");
      for (const entry of fs.readdirSync(pnpmStore)) {
        if (!entry.startsWith("tree-sitter-wasms@")) continue;
        push(path.join(pnpmStore, entry, "node_modules/tree-sitter-wasms/out"));
      }
    } catch {
      /* 该层没有 pnpm 存储 */
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, "tree-sitter-typescript.wasm"))) {
      wasmDirCache = candidate;
      return candidate;
    }
  }
  throw new Error(
    `未找到 tree-sitter-wasms 语法文件，已尝试：\n${candidates.join("\n")}\n` +
      "请确认 tree-sitter-wasms 已安装（pnpm install）。",
  );
}

function wasmPathFor(grammar: string): string {
  return path.join(findWasmDir(), `tree-sitter-${grammar}.wasm`);
}

/** 按文件选 grammar（tsx/jsx 特判） */
function grammarFor(relPath: string, entry: LanguageEntry | undefined): string | undefined {
  if (!entry) return undefined;
  if (relPath.endsWith(".tsx")) return "tsx";
  if (relPath.endsWith(".jsx")) return "javascript";
  return entry.treesitterGrammar;
}

function loadLanguage(relPath: string): Promise<LoadedLang> | undefined {
  const entry = languageByPath(relPath);
  const grammar = grammarFor(relPath, entry);
  if (!grammar) return undefined;
  let p = langCache.get(grammar);
  if (!p) {
    p = (async () => {
      await initParser();
      const language = await Language.load(wasmPathFor(grammar));
      return { entry, language };
    })().catch((err: Error) => {
      // 失败结果不缓存：修正安装/路径后无需重启即可重试
      langCache.delete(grammar);
      if (!warnedGrammars.has(grammar)) {
        warnedGrammars.add(grammar);
        console.warn(`[treesitter] grammar "${grammar}" 加载失败，已降级为纯文本索引：${err.message}`);
      }
      throw err;
    });
    langCache.set(grammar, p);
  }
  return p;
}

function toRange(node: SyntaxNode): Range {
  return {
    start: { line: node.startPosition.row, column: node.startPosition.column },
    end: { line: node.endPosition.row, column: node.endPosition.column },
  };
}

function extractName(node: SyntaxNode): string {
  const nameNode = node.childForFieldName("name");
  if (nameNode) return nameNode.text;
  // 回退：找第一个 identifier 类子节点
  for (let i = 0; i < node.namedChildCount; i++) {
    const child = node.namedChild(i);
    if (child && /identifier|type_identifier|constant/.test(child.type)) return child.text;
  }
  return "<anonymous>";
}

function firstLineSignature(node: SyntaxNode): string {
  const line = node.text.split("\n", 1)[0].trim().replace(/\s*\{$/, "");
  return line.length > 120 ? `${line.slice(0, 117)}...` : line;
}

function hasClassAncestor(node: SyntaxNode): boolean {
  let cur = node.parent;
  while (cur) {
    const kind = NODE_KINDS[cur.type];
    if (kind && CLASS_LIKE.has(kind)) return true;
    cur = cur.parent;
  }
  return false;
}

/**
 * 把紧贴符号上方的注释行纳入 fullRange（设计 5.2：fullRange 含 docstring/注释）。
 * 仅吸收**无空行间隔**的连续注释/注解，避免把上一条语句的尾注释误挂到当前符号。
 *
 * 注意 `export function foo` 中 function 的父节点是 export_statement，注释是
 * export_statement 的兄弟节点，因此先向外层包裹节点爬到声明本身。
 */
const DECL_WRAPPER_TYPES = new Set([
  "export_statement",
  "decorated_definition",
  "attribute_item",
  "attribute",
]);

const isDocSibling = (type: string): boolean =>
  /comment|attribute|annotation/.test(type);

function withLeadingComments(node: SyntaxNode): SyntaxNode {
  let first = node;
  while (first.parent && DECL_WRAPPER_TYPES.has(first.parent.type)) {
    first = first.parent;
  }
  for (;;) {
    const prev = first.previousSibling;
    if (!prev || !isDocSibling(prev.type)) break;
    if (prev.endPosition.row + 1 !== first.startPosition.row) break;
    first = prev;
  }
  return first;
}

function collectSymbols(node: SyntaxNode, relPath: string, language: string, out: SymbolNode[]): void {
  for (let i = 0; i < node.namedChildCount; i++) {
    const child = node.namedChild(i);
    if (!child) continue;
    let kind = NODE_KINDS[child.type];
    if (kind === "function" && hasClassAncestor(child)) kind = "method";
    if (kind) {
      const docStart = withLeadingComments(child);
      out.push({
        id: symbolId(relPath, child.startIndex, child.endIndex),
        kind,
        name: extractName(child),
        signature: firstLineSignature(child),
        range: toRange(child.childForFieldName("name") ?? child),
        fullRange: { start: toRange(docStart).start, end: toRange(child).end },
        children: [],
        language,
      });
      // 嵌套符号挂到最近的父符号下
      collectSymbols(child, relPath, language, out[out.length - 1].children);
    } else {
      collectSymbols(child, relPath, language, out);
    }
  }
}

function findSymbolAt(symbols: SymbolNode[], pos: Position): SymbolNode | null {
  let best: SymbolNode | null = null;
  for (const s of symbols) {
    const { start, end } = s.fullRange;
    const afterStart = pos.line > start.line || (pos.line === start.line && pos.column >= start.column);
    const beforeEnd = pos.line < end.line || (pos.line === end.line && pos.column <= end.column);
    if (afterStart && beforeEnd) {
      const inner = findSymbolAt(s.children, pos);
      best = inner ?? s;
    }
  }
  return best;
}

export const TreeSitterService = {
  /** 解析文件并提取符号（带按文件缓存；version 由调用方以 mtime/hash 传入） */
  async parse(relPath: string, text: string, version: number): Promise<ParseResult | null> {
    // 缓存版本含文本长度：同 path+version 但内容不同（如内存中编辑）不误命中
    const cacheVersion = version + text.length;
    const cached = parseCache.get(relPath);
    if (cached && cached.version === cacheVersion) {
      return { language: languageByPath(relPath)?.id ?? "plaintext", symbols: cached.symbols };
    }
    const loaded = loadLanguage(relPath);
    if (!loaded) return null;
    let entry: LanguageEntry | undefined;
    let language: Language;
    try {
      ({ entry, language } = await loaded);
    } catch {
      // grammar 缺失/损坏：该文件仍可被索引为整块文本（无符号）
      return null;
    }
    const parser = new Parser();
    try {
      parser.setLanguage(language);
      const tree = parser.parse(text);
      if (!tree) return { language: entry?.id ?? "plaintext", symbols: [] };
      const symbols: SymbolNode[] = [];
      collectSymbols(tree.rootNode, relPath, entry?.id ?? "plaintext", symbols);
      parseCache.set(relPath, { version: cacheVersion, symbols });
      return { language: entry?.id ?? "plaintext", symbols };
    } finally {
      parser.delete();
    }
  },

  async getSymbols(relPath: string, text: string, version: number): Promise<SymbolNode[]> {
    return (await this.parse(relPath, text, version))?.symbols ?? [];
  },

  async symbolAtPosition(
    relPath: string,
    text: string,
    version: number,
    pos: Position,
  ): Promise<SymbolNode | null> {
    const result = await this.parse(relPath, text, version);
    if (!result) return null;
    return findSymbolAt(result.symbols, pos);
  },

  /** 按 id 在符号树中查找 */
  findById(symbols: SymbolNode[], id: string): SymbolNode | null {
    for (const s of symbols) {
      if (s.id === id) return s;
      const inner = this.findById(s.children, id);
      if (inner) return inner;
    }
    return null;
  },
};

export type TreeSitterServiceType = typeof TreeSitterService;
