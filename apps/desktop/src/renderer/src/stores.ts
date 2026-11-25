/**
 * 全局状态（zustand）—— 工作区 / 当前文件 / 符号 / 对话。
 */
import { create } from "zustand";
import type {
  AskScope,
  ChatStreamEvent,
  DiagnosticInfo,
  FileNode,
  Range,
  SymbolNode,
  TextDocument,
} from "@guanzhao/protocol";

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  tools?: string[];
  error?: boolean;
}

interface AppState {
  rootPath: string | null;
  rootName: string | null;
  /** relPath -> 子节点 */
  treeCache: Record<string, FileNode[]>;
  expanded: Record<string, boolean>;
  currentDoc: TextDocument | null;
  currentSymbols: SymbolNode[];
  selection: Range | null;
  cursorLine: number;
  messages: ChatMessage[];
  streaming: boolean;
  pendingScope: "auto" | "file" | "project";
  lastError: string | null;
  indexProgress: { done: number; total: number; current: string } | null;
  indexDone: boolean;
  diagnosticsByPath: Record<string, DiagnosticInfo[]>;
  /** 引用跳转请求：打开文件后 reveal 并高亮 */
  revealRequest: { path: string; startLine: number; endLine: number } | null;

  openWorkspace: () => Promise<void>;
  loadTree: (relPath: string) => Promise<void>;
  toggleDir: (relPath: string) => Promise<void>;
  openFile: (relPath: string) => Promise<void>;
  openFileAt: (relPath: string, startLine: number, endLine: number) => Promise<void>;
  refreshSymbols: () => Promise<void>;
  setSelection: (range: Range | null) => void;
  setCursorLine: (line: number) => void;
  setPendingScope: (s: AppState["pendingScope"]) => void;
  ask: (question: string) => Promise<void>;
  handleStreamEvent: (e: ChatStreamEvent) => void;
  handleIndexProgress: (p: { done: number; total: number; current: string }) => void;
  handleDiagnosticsEvent: (path: string) => void;
  clearReveal: () => void;
}

function findEnclosing(symbols: SymbolNode[], range: Range): SymbolNode | null {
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

export const useApp = create<AppState>((set, get) => ({
  rootPath: null,
  rootName: null,
  treeCache: {},
  expanded: {},
  currentDoc: null,
  currentSymbols: [],
  selection: null,
  cursorLine: 0,
  messages: [],
  streaming: false,
  pendingScope: "auto",
  lastError: null,
  indexProgress: null,
  indexDone: false,
  diagnosticsByPath: {},
  revealRequest: null,

  openWorkspace: async () => {
    try {
      const { rootPath, name } = await window.guanzhao.workspace.open();
      set({
        rootPath,
        rootName: name,
        treeCache: {},
        expanded: { "": true },
        indexProgress: null,
        indexDone: false,
      });
      await get().loadTree("");
    } catch (err) {
      if ((err as Error).message !== "cancelled") {
        set({ lastError: (err as Error).message });
      }
    }
  },

  loadTree: async (relPath: string) => {
    const nodes = await window.guanzhao.workspace.getTree(relPath);
    set((s) => ({ treeCache: { ...s.treeCache, [relPath]: nodes } }));
  },

  toggleDir: async (relPath: string) => {
    const { expanded, treeCache, loadTree } = get();
    const next = !expanded[relPath];
    set({ expanded: { ...expanded, [relPath]: next } });
    if (next && !treeCache[relPath]) await loadTree(relPath);
  },

  openFile: async (relPath: string) => {
    const doc = await window.guanzhao.workspace.readFile(relPath);
    set({ currentDoc: doc, selection: null, cursorLine: 0 });
    await get().refreshSymbols();
  },

  openFileAt: async (relPath: string, startLine: number, endLine: number) => {
    await get().openFile(relPath);
    set({ revealRequest: { path: relPath, startLine, endLine } });
  },

  refreshSymbols: async () => {
    const doc = get().currentDoc;
    if (!doc) return;
    try {
      const symbols = await window.guanzhao.outline.getSymbols(doc.path);
      set({ currentSymbols: symbols });
    } catch {
      set({ currentSymbols: [] });
    }
  },

  setSelection: (range) => set({ selection: range }),
  setCursorLine: (line) => set({ cursorLine: line }),
  setPendingScope: (s) => set({ pendingScope: s }),

  ask: async (question: string) => {
    const { currentDoc, selection, currentSymbols, pendingScope, messages, streaming } = get();
    if (!question.trim() || streaming) return;

    let scope: AskScope;
    if (pendingScope === "project") {
      scope = { type: "project", workspaceId: get().rootPath ?? "" };
    } else if (pendingScope === "file" || !currentDoc) {
      if (!currentDoc) {
        set({ lastError: "请先打开一个文件，或选择'整个项目'作用域" });
        return;
      }
      scope = { type: "file", path: currentDoc.path };
    } else if (selection) {
      scope = { type: "block", path: currentDoc.path, range: selection };
    } else {
      const sym = findEnclosing(currentSymbols, {
        start: { line: get().cursorLine, column: 0 },
        end: { line: get().cursorLine, column: 0 },
      });
      if (sym && (sym.kind === "function" || sym.kind === "method")) {
        scope = { type: "function", path: currentDoc.path, symbolId: sym.id };
      } else if (sym && (sym.kind === "class" || sym.kind === "interface" || sym.kind === "struct")) {
        scope = { type: "class", path: currentDoc.path, symbolId: sym.id };
      } else {
        scope = { type: "file", path: currentDoc.path };
      }
    }

    set({
      messages: [...messages, { role: "user", content: question }, { role: "assistant", content: "" }],
      streaming: true,
      lastError: null,
    });
    try {
      await window.guanzhao.chat.ask({ scope, question });
    } catch (err) {
      set({
        streaming: false,
        lastError: (err as Error).message,
      });
    }
  },

  handleStreamEvent: (e) => {
    const { messages } = get();
    const last = messages[messages.length - 1];
    if (!last || last.role !== "assistant") return;
    const clone = [...messages];
    const updated: ChatMessage = { ...last };
    switch (e.kind) {
      case "text_delta":
        updated.content += e.delta;
        break;
      case "tool_start":
        updated.tools = [...(updated.tools ?? []), e.toolName];
        break;
      case "tool_end":
        break;
      case "settled":
        set({ messages: [...clone.slice(0, -1), updated], streaming: false });
        if (updated.content.trim()) {
          void window.guanzhao.chat.saveAssistant(e.sessionId, updated.content);
        }
        return;
      case "error":
        updated.content += `\n\n> ⚠️ ${e.message}`;
        updated.error = true;
        break;
    }
    clone[clone.length - 1] = updated;
    set({ messages: clone });
  },

  handleIndexProgress: (p) => {
    const done = p.total > 0 && p.done >= p.total;
    set({ indexProgress: p, indexDone: done });
  },

  handleDiagnosticsEvent: (path) => {
    void window.guanzhao.lsp.diagnostics(path).then((diags) => {
      set((s) => ({ diagnosticsByPath: { ...s.diagnosticsByPath, [path]: diags } }));
    });
  },

  clearReveal: () => set({ revealRequest: null }),
}));
