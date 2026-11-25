/**
 * Global state (zustand): workspace / current file / symbols / conversation.
 */
import { create } from "zustand";
import { applyTheme, cachedTheme, normalizeTheme, type Theme } from "../lib/theme";
import { applyFonts, cachedFonts, normalizeFonts, type FontSettings } from "../lib/fonts";
import type {
  AskScope,
  ChatStreamEvent,
  CodeNote,
  DiagnosticInfo,
  FileNode,
  IndexProgressEvent,
  LocationRef,
  NoteAnchor,
  Range,
  SymbolNode,
  TextDocument,
} from "@guanzhao/protocol";

export interface ChatToolRun {
  name: string;
  state: "running" | "ok" | "error";
  startedAt: number;
  endedAt?: number;
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  /** Model thinking stream (only set during streaming/replay) */
  thinking?: string;
  toolRuns?: ChatToolRun[];
  error?: boolean;
  /** Whether this turn was aborted by the user */
  aborted?: boolean;
  /** Turn start/end timestamps and duration (for the waiting indicator and completion state) */
  startedAt?: number;
  finishedAt?: number;
  durationMs?: number;
  /** Time of the last stream event: tells "still generating" apart from "stuck" */
  lastEventAt?: number;
  /** Original question and code anchor for this Q&A (used by "save as note") */
  question?: string;
  anchor?: NoteAnchor;
}

export interface NoteDraft {
  mode: "create" | "edit";
  id?: string;
  anchor?: NoteAnchor;
  title: string;
  body: string;
  /** Comma-separated tag input */
  tags: string;
  question?: string;
  answer?: string;
}

interface AppState {
  rootPath: string | null;
  rootName: string | null;
  /** relPath -> child nodes */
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
  indexProgress: IndexProgressEvent | null;
  indexDone: boolean;
  diagnosticsByPath: Record<string, DiagnosticInfo[]>;
  /** Reference jump request: reveal and highlight after opening the file */
  revealRequest: { path: string; startLine: number; endLine: number } | null;
  /** LSP find-references results ("References" tab in the right pane) */
  references: LocationRef[] | null;
  referencesFor: { path: string; line: number } | null;
  /** Session owning the current conversation (returned by the main process after the first
   * question, reused by subsequent ones) */
  currentSessionId: string | null;
  notes: CodeNote[];
  noteDraft: NoteDraft | null;
  theme: Theme;
  fonts: FontSettings;
  /** Monaco render status (for settings diagnostics): "" | "ok" | "failed: …" */
  monacoStatus: string;

  openWorkspace: () => Promise<void>;
  loadTree: (relPath: string) => Promise<void>;
  toggleDir: (relPath: string) => Promise<void>;
  openFile: (relPath: string) => Promise<void>;
  openFileAt: (relPath: string, startLine: number, endLine: number) => Promise<void>;
  /** If the target file is already open, only reveal (avoids re-reading it and losing scroll) */
  revealAt: (relPath: string, startLine: number, endLine: number) => void;
  refreshSymbols: () => Promise<void>;
  setSelection: (range: Range | null) => void;
  setCursorLine: (line: number) => void;
  setPendingScope: (s: AppState["pendingScope"]) => void;
  ask: (question: string) => Promise<void>;
  abort: () => Promise<void>;
  findReferences: (relPath: string, position: { line: number; column: number }) => Promise<void>;
  clearReferences: () => void;
  newConversation: () => void;
  /** Restore a session from history replay: later questions reuse that pi session context */
  resumeSession: (sessionId: string, messages: ChatMessage[]) => void;
  handleStreamEvent: (e: ChatStreamEvent) => void;
  handleIndexProgress: (p: IndexProgressEvent) => void;
  handleDiagnosticsEvent: (path: string) => void;
  clearReveal: () => void;
  refreshNotes: () => Promise<void>;
  beginNoteFromSelection: () => void;
  beginNoteFromAnswer: (messageIndex: number) => void;
  beginEditNote: (note: CodeNote) => void;
  updateNoteDraft: (patch: Partial<NoteDraft>) => void;
  cancelNoteDraft: () => void;
  saveNoteDraft: () => Promise<void>;
  deleteNote: (id: string) => Promise<void>;
  setTheme: (theme: Theme) => void;
  syncTheme: () => Promise<void>;
  saveFonts: (fonts: FontSettings) => Promise<void>;
  syncFonts: () => Promise<void>;
  setMonacoStatus: (status: string) => void;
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

function findById(nodes: SymbolNode[], id: string): SymbolNode | null {
  for (const n of nodes) {
    if (n.id === id) return n;
    const inner = findById(n.children, id);
    if (inner) return inner;
  }
  return null;
}

/** Ask scope -> note anchor (project scope has no anchor) */
function anchorFromScope(
  scope: AskScope,
  symbols: SymbolNode[],
  doc: TextDocument | null,
): NoteAnchor | undefined {
  if (scope.type === "project") return undefined;
  if (scope.type === "file") {
    const end = doc ? Math.max(0, doc.text.split("\n").length - 1) : 0;
    return { path: scope.path, startLine: 0, endLine: end };
  }
  if (scope.type === "block") {
    return { path: scope.path, startLine: scope.range.start.line, endLine: scope.range.end.line };
  }
  const sym = findById(symbols, scope.symbolId);
  return {
    path: scope.path,
    startLine: sym?.fullRange.start.line ?? 0,
    endLine: sym?.fullRange.end.line ?? 0,
  };
}

function baseName(relPath: string): string {
  const idx = relPath.lastIndexOf("/");
  return idx >= 0 ? relPath.slice(idx + 1) : relPath;
}

function rangeLabel(anchor: NoteAnchor | undefined): string {
  return anchor ? `${baseName(anchor.path)}:L${anchor.startLine + 1}-L${anchor.endLine + 1}` : "项目级";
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
  references: null,
  referencesFor: null,
  currentSessionId: null,
  notes: [],
  noteDraft: null,
  theme: cachedTheme(),
  fonts: cachedFonts(),
  monacoStatus: "",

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
        currentDoc: null,
        currentSymbols: [],
        messages: [],
        currentSessionId: null,
        notes: [],
        noteDraft: null,
      });
      await Promise.all([get().loadTree(""), get().refreshNotes()]);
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
    try {
      const doc = await window.guanzhao.workspace.readFile(relPath);
      set({ currentDoc: doc, selection: null, cursorLine: 0, lastError: null });
      await get().refreshSymbols();
    } catch (err) {
      // The reference may be a model hallucination or a deleted file: surface a visible
      // error instead of an unhandled rejection
      set({ lastError: `无法打开 ${relPath}：${(err as Error).message}` });
    }
  },

  openFileAt: async (relPath: string, startLine: number, endLine: number) => {
    await get().openFile(relPath);
    if (get().currentDoc?.path !== relPath) return;
    set({ revealRequest: { path: relPath, startLine, endLine } });
  },

  revealAt: (relPath, startLine, endLine) => {
    if (get().currentDoc?.path === relPath) {
      set({ revealRequest: { path: relPath, startLine, endLine } });
      return;
    }
    void get().openFileAt(relPath, startLine, endLine);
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
        scope = {
          type: "function",
          path: currentDoc.path,
          symbolId: sym.id,
          range: sym.fullRange,
          signature: sym.signature,
          name: sym.name,
        };
      } else if (sym && (sym.kind === "class" || sym.kind === "interface" || sym.kind === "struct")) {
        scope = {
          type: "class",
          path: currentDoc.path,
          symbolId: sym.id,
          range: sym.fullRange,
          signature: sym.signature,
          name: sym.name,
        };
      } else {
        scope = { type: "file", path: currentDoc.path };
      }
    }

    const anchor = anchorFromScope(scope, currentSymbols, currentDoc);
    const sessionId = get().currentSessionId ?? undefined;
    const now = Date.now();
    set({
      messages: [
        ...messages,
        { role: "user", content: question, question, anchor },
        {
          role: "assistant",
          content: "",
          question,
          anchor,
          startedAt: now,
          lastEventAt: now,
          toolRuns: [],
        },
      ],
      streaming: true,
      lastError: null,
    });
    try {
      const result = await window.guanzhao.chat.ask({ sessionId, scope, question });
      set({ currentSessionId: result.sessionId });
    } catch (err) {
      // The main process may already push an error event to the renderer, so this can
      // duplicate; only fill in a fallback notice for an empty assistant message
      set((s) => {
        const next = [...s.messages];
        const last = next[next.length - 1];
        if (last?.role === "assistant" && !last.content.trim()) {
          next[next.length - 1] = {
            ...last,
            content: `> ⚠️ ${(err as Error).message}`,
            error: true,
          };
        }
        return { messages: next, streaming: false, lastError: (err as Error).message };
      });
    }
  },

  abort: async () => {
    const sessionId = get().currentSessionId;
    if (!sessionId) return;
    try {
      await window.guanzhao.chat.abort(sessionId);
    } catch (err) {
      set({ lastError: `中止失败：${(err as Error).message}` });
    }
  },

  findReferences: async (relPath, position) => {
    try {
      const refs = await window.guanzhao.lsp.references(relPath, position);
      set({ references: refs, referencesFor: { path: relPath, line: position.line } });
    } catch (err) {
      set({ references: [], lastError: `查找引用失败：${(err as Error).message}` });
    }
  },

  clearReferences: () => set({ references: null, referencesFor: null }),

  newConversation: () => {
    if (get().streaming) return;
    set({ messages: [], currentSessionId: null });
  },

  resumeSession: (sessionId, messages) => {
    if (get().streaming) return;
    set({ currentSessionId: sessionId, messages, lastError: null });
  },

  handleStreamEvent: (e) => {
    const { messages } = get();
    const last = messages[messages.length - 1];
    if (!last || last.role !== "assistant") return;
    const clone = [...messages];
    const updated: ChatMessage = { ...last };
    const now = Date.now();
    switch (e.kind) {
      case "text_delta":
        updated.content += e.delta;
        updated.lastEventAt = now;
        break;
      case "thinking_delta":
        updated.thinking = (updated.thinking ?? "") + e.delta;
        updated.lastEventAt = now;
        break;
      case "tool_start":
        updated.toolRuns = [
          ...(updated.toolRuns ?? []),
          { name: e.toolName, state: "running", startedAt: now },
        ];
        updated.lastEventAt = now;
        break;
      case "tool_end": {
        const runs = [...(updated.toolRuns ?? [])];
        for (let i = runs.length - 1; i >= 0; i--) {
          if (runs[i].state === "running" && runs[i].name === e.toolName) {
            runs[i] = { ...runs[i], state: e.ok ? "ok" : "error", endedAt: now };
            break;
          }
        }
        updated.toolRuns = runs;
        updated.lastEventAt = now;
        break;
      }
      case "settled": {
        if (e.aborted && !updated.content.trim()) updated.content = "（已中止）";
        updated.aborted = e.aborted;
        updated.finishedAt = now;
        updated.durationMs = now - (updated.startedAt ?? now);
        set({ messages: [...clone.slice(0, -1), updated], streaming: false });
        if (updated.content.trim()) {
          void window.guanzhao.chat.saveAssistant(e.sessionId, updated.content);
        }
        return;
      }
      case "error":
        updated.content += `\n\n> ⚠️ ${e.message}`;
        updated.error = true;
        updated.lastEventAt = now;
        break;
    }
    clone[clone.length - 1] = updated;
    set({ messages: clone });
  },

  handleIndexProgress: (p) => {
    if (p.error) {
      // Either the lexical or vector phase can fail; report uniformly (leaves an
      // already-ready indexDone state untouched)
      set({ indexProgress: p, lastError: `索引失败：${p.error}` });
      return;
    }
    // indexDone only means the lexical index is ready; the vector phase is shown separately
    if (p.phase === "vector") {
      set({ indexProgress: p });
      return;
    }
    // An empty project (total=0) also counts as indexing complete
    const done = p.total === 0 || p.done >= p.total;
    set({ indexProgress: p, indexDone: done });
  },

  handleDiagnosticsEvent: (path) => {
    void window.guanzhao.lsp.diagnostics(path).then((diags) => {
      set((s) => ({ diagnosticsByPath: { ...s.diagnosticsByPath, [path]: diags } }));
    });
  },

  clearReveal: () => set({ revealRequest: null }),

  refreshNotes: async () => {
    if (!get().rootPath) {
      set({ notes: [] });
      return;
    }
    try {
      set({ notes: await window.guanzhao.notes.list() });
    } catch (err) {
      set({ lastError: (err as Error).message });
    }
  },

  beginNoteFromSelection: () => {
    const { currentDoc, selection, cursorLine, currentSymbols } = get();
    if (!currentDoc) {
      set({ lastError: "请先打开一个文件再添加笔记" });
      return;
    }
    let start = selection?.start.line ?? cursorLine;
    let end = selection?.end.line ?? cursorLine;
    if (!selection) {
      const sym = findEnclosing(currentSymbols, {
        start: { line: cursorLine, column: 0 },
        end: { line: cursorLine, column: 0 },
      });
      if (sym) {
        start = sym.fullRange.start.line;
        end = sym.fullRange.end.line;
      }
    }
    const anchor = { path: currentDoc.path, startLine: start, endLine: end };
    set({
      noteDraft: { mode: "create", anchor, title: rangeLabel(anchor), body: "", tags: "" },
    });
  },

  beginNoteFromAnswer: (messageIndex) => {
    const msg = get().messages[messageIndex];
    if (!msg || msg.role !== "assistant" || !msg.content.trim()) return;
    const question = msg.question ?? "关于所选代码的问答";
    set({
      noteDraft: {
        mode: "create",
        anchor: msg.anchor,
        title: question.slice(0, 60),
        body: msg.content,
        tags: "",
        question: msg.question,
        answer: msg.content,
      },
    });
  },

  beginEditNote: (note) => {
    set({
      noteDraft: {
        mode: "edit",
        id: note.id,
        anchor: note.anchor,
        title: note.title,
        body: note.body,
        tags: note.tags.join(", "),
        question: note.question,
        answer: note.answer,
      },
    });
  },

  updateNoteDraft: (patch) => {
    const draft = get().noteDraft;
    if (draft) set({ noteDraft: { ...draft, ...patch } });
  },

  cancelNoteDraft: () => set({ noteDraft: null }),

  saveNoteDraft: async () => {
    const draft = get().noteDraft;
    if (!draft) return;
    const tags = draft.tags
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
    const title = draft.title.trim() || "未命名笔记";
    try {
      if (draft.mode === "edit" && draft.id) {
        await window.guanzhao.notes.update(draft.id, {
          anchor: draft.anchor ?? null,
          title,
          body: draft.body,
          tags,
          question: draft.question ?? null,
          answer: draft.answer ?? null,
        });
      } else {
        await window.guanzhao.notes.create({
          anchor: draft.anchor,
          title,
          body: draft.body,
          tags,
          question: draft.question,
          answer: draft.answer,
        });
      }
      set({ noteDraft: null });
      await get().refreshNotes();
    } catch (err) {
      set({ lastError: (err as Error).message });
    }
  },

  deleteNote: async (id) => {
    try {
      await window.guanzhao.notes.remove(id);
      await get().refreshNotes();
    } catch (err) {
      set({ lastError: (err as Error).message });
    }
  },

  setTheme: (theme) => {
    applyTheme(theme);
    set({ theme });
    void window.guanzhao.settings.setTheme(theme).catch(() => undefined);
  },

  syncTheme: async () => {
    try {
      const theme = normalizeTheme(await window.guanzhao.settings.theme());
      applyTheme(theme);
      set({ theme });
    } catch {
      /* keep the cached value */
    }
  },

  saveFonts: async (fonts) => {
    const saved = normalizeFonts(
      await window.guanzhao.settings.saveFonts({
        english: fonts.english,
        chinese: fonts.chinese,
        size: fonts.size,
      }),
    );
    applyFonts(saved);
    set({ fonts: saved });
  },

  syncFonts: async () => {
    try {
      const fonts = normalizeFonts(await window.guanzhao.settings.fonts());
      applyFonts(fonts);
      set({ fonts });
    } catch {
      /* keep the cached value */
    }
  },

  setMonacoStatus: (status) => set({ monacoStatus: status }),
}));
