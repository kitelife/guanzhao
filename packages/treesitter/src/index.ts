/**
 * TreeSitterService —— 语言无关的语法结构提取（设计文档 5.2）。
 *
 * 说明：符号提取采用"节点类型分类表 + 泛化遍历"而非逐语言 Query DSL，
 * 对 M1 覆盖面/维护成本更优；Query DSL 精化留待 M2 按语言补充。
 */
import { createRequire } from "node:module";
import path from "node:path";
import { Parser, Language, type Node as SyntaxNode } from "web-tree-sitter";
import { languageByPath, type LanguageEntry } from "@guanzhao/lang-registry";
import type { Position, Range, SymbolKind, SymbolNode } from "@guanzhao/protocol";
import { symbolId } from "@guanzhao/shared";

const require = createRequire(import.meta.url);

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
const parseCache = new Map<string, { version: number; symbols: SymbolNode[] }>();

function initParser(): Promise<void> {
  if (!parserReady) parserReady = Parser.init();
  return parserReady;
}

function wasmPathFor(grammar: string): string {
  // tree-sitter-wasms 的 out/ 目录随包分发
  const pkgJson = require.resolve("tree-sitter-wasms/package.json");
  return path.join(path.dirname(pkgJson), "out", `tree-sitter-${grammar}.wasm`);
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
    })();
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

function collectSymbols(node: SyntaxNode, relPath: string, language: string, out: SymbolNode[]): void {
  for (let i = 0; i < node.namedChildCount; i++) {
    const child = node.namedChild(i);
    if (!child) continue;
    let kind = NODE_KINDS[child.type];
    if (kind === "function" && hasClassAncestor(child)) kind = "method";
    if (kind) {
      out.push({
        id: symbolId(relPath, child.startIndex, child.endIndex),
        kind,
        name: extractName(child),
        signature: firstLineSignature(child),
        range: toRange(child.childForFieldName("name") ?? child),
        fullRange: toRange(child),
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
    const { entry, language } = await loaded;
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
