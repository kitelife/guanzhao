import type { Range, SymbolNode, TextDocument } from "@guanzhao/protocol";

export interface AutoScopePreview {
  kind: "selection" | "symbol" | "file" | "none";
  path: string;
  startLine: number;
  endLine: number;
  /** Selected code (only for kind === "selection") */
  selectedText?: string;
  /** Enclosing symbol that auto mode would ask about */
  symbol?: Pick<SymbolNode, "kind" | "name" | "signature" | "fullRange">;
}

/** Deepest symbol whose full range contains `range.start`. */
export function findEnclosingSymbol(symbols: SymbolNode[], range: Range): SymbolNode | null {
  let best: SymbolNode | null = null;
  const pos = range.start;
  const visit = (nodes: SymbolNode[]) => {
    for (const s of nodes) {
      const { start, end } = s.fullRange;
      const after = pos.line > start.line || (pos.line === start.line && pos.column >= start.column);
      const before = pos.line < end.line || (pos.line === end.line && pos.column <= end.column);
      if (after && before) {
        best = s;
        visit(s.children);
      }
    }
  };
  visit(symbols);
  return best;
}

/**
 * Mirrors the scope resolution used by `ask` in auto mode, so the composer can show the
 * exact context that will be sent: selection -> enclosing function/class -> whole file.
 */
export function describeAutoScope(
  doc: TextDocument | null,
  selection: Range | null,
  cursorLine: number,
  symbols: SymbolNode[],
): AutoScopePreview {
  if (!doc) {
    return { kind: "none", path: "", startLine: 0, endLine: 0 };
  }
  if (selection) {
    // Stop splitting at the selection end; huge files would otherwise be scanned on every
    // drag-selection update just to render a short preview.
    const lines = doc.text.split("\n", selection.end.line + 2);
    const selectedText = lines
      .slice(selection.start.line, selection.end.line + 1)
      .join("\n")
      .trim();
    return {
      kind: "selection",
      path: doc.path,
      startLine: selection.start.line,
      endLine: selection.end.line,
      selectedText,
    };
  }
  const symbol = findEnclosingSymbol(symbols, {
    start: { line: cursorLine, column: 0 },
    end: { line: cursorLine, column: 0 },
  });
  if (
    symbol &&
    (symbol.kind === "function" ||
      symbol.kind === "method" ||
      symbol.kind === "class" ||
      symbol.kind === "interface" ||
      symbol.kind === "struct")
  ) {
    return {
      kind: "symbol",
      path: doc.path,
      startLine: symbol.fullRange.start.line,
      endLine: symbol.fullRange.end.line,
      symbol,
    };
  }
  return {
    kind: "file",
    path: doc.path,
    startLine: 0,
    endLine: Math.max(0, doc.text.split("\n").length - 1),
  };
}
