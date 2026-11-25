/**
 * In-browser outline/symbol extraction (web-tree-sitter + grammars in public/wasm).
 *
 * Indexing uses heuristic symbols on the Go side; here we keep the precise AST and handle the
 * outline, cursor scope, and "enclosing function" detection, sending the exact range to Go
 * along with each question.
 */
import { Parser, Language, type Node as SyntaxNode } from "web-tree-sitter";
import { languageByPath, type LanguageEntry } from "@guanzhao/lang-registry";
import type { Position, Range, SymbolKind, SymbolNode } from "@guanzhao/protocol";
import { symbolId } from "@guanzhao/shared";

const NODE_KINDS: Record<string, SymbolKind> = {
  class_declaration: "class",
  class_definition: "class",
  class_specifier: "class",
  class: "class",
  impl_item: "class",
  interface_declaration: "interface",
  trait_item: "interface",
  trait_specifier: "interface",
  struct_item: "struct",
  struct_specifier: "struct",
  enum_item: "enum",
  enum_declaration: "enum",
  enum_specifier: "enum",
  function_declaration: "function",
  function_definition: "function",
  function_item: "function",
  generator_function_declaration: "function",
  method_definition: "method",
  method_declaration: "method",
  constructor_declaration: "method",
};

const CLASS_LIKE: ReadonlySet<string> = new Set(["class", "interface", "struct", "enum"]);

const DECL_WRAPPER_TYPES = new Set(["export_statement", "decorated_definition", "attribute_item", "attribute"]);

let parserReady: Promise<void> | null = null;
const langCache = new Map<string, Promise<Language>>();

function wasmUrl(name: string): string {
  return new URL(`/wasm/${name}`, window.location.href).href;
}

function initParser(): Promise<void> {
  if (!parserReady) {
    parserReady = Parser.init({ locateFile: (path: string) => wasmUrl(path) });
  }
  return parserReady;
}

function grammarFor(relPath: string, entry: LanguageEntry | undefined): string | undefined {
  if (!entry) return undefined;
  if (relPath.endsWith(".tsx")) return "tsx";
  if (relPath.endsWith(".jsx")) return "javascript";
  return entry.treesitterGrammar;
}

function loadLanguage(grammar: string): Promise<Language> {
  let cached = langCache.get(grammar);
  if (!cached) {
    cached = (async () => {
      await initParser();
      return Language.load(wasmUrl(`tree-sitter-${grammar}.wasm`));
    })().catch((err: Error) => {
      langCache.delete(grammar);
      throw err;
    });
    langCache.set(grammar, cached);
  }
  return cached;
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

const isDocSibling = (type: string): boolean => /comment|attribute|annotation/.test(type);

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

function collectSymbols(
  node: SyntaxNode,
  relPath: string,
  language: string,
  out: SymbolNode[],
): void {
  for (let i = 0; i < node.namedChildCount; i++) {
    const child = node.namedChild(i);
    if (!child) continue;
    let kind = NODE_KINDS[child.type];
    if (kind === "function" && hasClassAncestor(child)) kind = "method";
    if (kind) {
      const docStart = withLeadingComments(child);
      const symbol: SymbolNode = {
        id: symbolId(relPath, child.startIndex, child.endIndex),
        kind,
        name: extractName(child),
        signature: firstLineSignature(child),
        range: toRange(child.childForFieldName("name") ?? child),
        fullRange: { start: toRange(docStart).start, end: toRange(child).end },
        children: [],
        language,
      };
      collectSymbols(child, relPath, language, symbol.children);
      out.push(symbol);
    } else {
      collectSymbols(child, relPath, language, out);
    }
  }
}

function findSymbolAt(symbols: SymbolNode[], pos: Position): SymbolNode | null {
  let best: SymbolNode | null = null;
  for (const symbol of symbols) {
    const { start, end } = symbol.fullRange;
    const afterStart = pos.line > start.line || (pos.line === start.line && pos.column >= start.column);
    const beforeEnd = pos.line < end.line || (pos.line === end.line && pos.column <= end.column);
    if (afterStart && beforeEnd) {
      const inner = findSymbolAt(symbol.children, pos);
      best = inner ?? symbol;
    }
  }
  return best;
}

async function parse(relPath: string, text: string): Promise<SymbolNode[] | null> {
  const entry = languageByPath(relPath);
  const grammar = grammarFor(relPath, entry);
  if (!grammar) return null;
  let language: Language;
  try {
    language = await loadLanguage(grammar);
  } catch {
    return null;
  }
  const parser = new Parser();
  try {
    parser.setLanguage(language);
    const tree = parser.parse(text);
    if (!tree) return [];
    const symbols: SymbolNode[] = [];
    collectSymbols(tree.rootNode, relPath, entry?.id ?? "plaintext", symbols);
    return symbols;
  } finally {
    parser.delete();
  }
}

export const outlineService = {
  async getSymbols(relPath: string): Promise<SymbolNode[]> {
    const doc = await window.guanzhao.workspace.readFile(relPath);
    return (await parse(relPath, doc.text)) ?? [];
  },
  async symbolAt(relPath: string, position: Position): Promise<SymbolNode | null> {
    const doc = await window.guanzhao.workspace.readFile(relPath);
    const symbols = await parse(relPath, doc.text);
    if (!symbols) return null;
    return findSymbolAt(symbols, position);
  },
  findById(symbols: SymbolNode[], id: string): SymbolNode | null {
    for (const symbol of symbols) {
      if (symbol.id === id) return symbol;
      const inner = this.findById(symbol.children, id);
      if (inner) return inner;
    }
    return null;
  },
};
