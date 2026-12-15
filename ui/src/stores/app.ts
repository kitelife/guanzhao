/**
 * Global state (zustand): workspace / current file / symbols / conversation.
 */
import { create } from "zustand";
import { applyTheme, cachedTheme, normalizeTheme, type Theme } from "../lib/theme";
import { applyFonts, cachedFonts, normalizeFonts, type FontSettings } from "../lib/fonts";
import { isCancellationReason } from "../lib/errors";
import { cachedTabLayout, saveTabLayout, type TabLayout } from "../lib/tab-layout";
import { cachedProjects, saveProjects, type ProjectTab } from "../lib/projects";
import { findEnclosingSymbol } from "../lib/ask-scope";
import { messagesFromReplay } from "../lib/chat-replay";
import { cachedSessionFor, saveSessionFor } from "../lib/project-sessions";
import { DEFAULT_TERMINAL_CONFIG } from "../lib/terminal";
import {
  cachedShortcuts,
  defaultShortcuts,
  saveShortcuts,
  type ShortcutAction,
  type ShortcutBinding,
  type ShortcutMap,
} from "../lib/shortcuts";
import type {
  AskScope,
  ChatStreamEvent,
  CodeNote,
  DiagnosticInfo,
  FileNode,
  GitRepoInfo,
  IndexProgressEvent,
  LocationRef,
  NoteAnchor,
  Range,
  ReadingProjectState,
  SymbolNode,
  TerminalConfig,
  TerminalStatus,
  TextDocument,
  TextSearchMatch,
  WorkspaceChanges,
} from "@guanzhao/protocol";

/** Right-panel tabs; references and implementation results share the same panel. */
export type RightTab = "files" | "outline" | "problems" | "references";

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
  /**
   * Kind of the last stream event applied to this message. The model emits text in several
   * separate blocks (thinking, tool round trips in between); knowing where a block starts is
   * what lets us keep them from being glued into one paragraph.
   */
  lastEventKind?: string;
  /** Original question and code anchor for this Q&A (used by "save as note") */
  question?: string;
  anchor?: NoteAnchor;
}

/**
 * Separator to put in front of a new text block. Continuation deltas of the same block are
 * appended verbatim; the first delta after thinking / a tool call starts a new Markdown block
 * and needs a blank line so that headings, lists, tables and fences are parsed as blocks.
 */
function blockSeparator(previousKind: string | undefined, existing: string, delta: string): string {
  if (previousKind === "text_delta" || !existing.trim() || /^\n/.test(delta)) return "";
  if (/\n\n$/.test(existing)) return "";
  return existing.endsWith("\n") ? "\n" : "\n\n";
}

export type NoticeLevel = "error" | "warn" | "info";

/** A user-visible exception/notification. Kept in a bounded list for the title-bar center. */
export interface AppNotice {
  id: number;
  level: NoticeLevel;
  message: string;
  at: number;
  /** Times the same message was reported (repeats collapse into one row) */
  count: number;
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


/**
 * Editor tab bookkeeping. Tabs are ordered by the order the user opened them, not by the
 * order asynchronous file reads happen to finish. `latestOpenRequest` keeps a slow read
 * from stealing focus after the user clicked another file/tab.
 */
let nextOpenOrder = 0;
let latestOpenRequest = 0;
let workspaceEpoch = 0;
let searchEpoch = 0;
const openOrderByPath = new Map<string, number>();
/** Latest on-disk reload per path, so a slow read cannot overwrite a newer one. */
const docChangeSeq = new Map<string, number>();

function parentDir(relPath: string): string {
  const idx = relPath.lastIndexOf("/");
  return idx >= 0 ? relPath.slice(0, idx) : "";
}

interface AppState {
  rootPath: string | null;
  rootName: string | null;
  /** relPath -> child nodes */
  treeCache: Record<string, FileNode[]>;
  expanded: Record<string, boolean>;
  /** Open documents in tab order (the order the user first opened them). */
  openDocs: TextDocument[];
  /** Per-file Monaco scroll offsets, persisted with the project reading state. */
  scrollTops: Record<string, number>;
  currentDoc: TextDocument | null;
  currentSymbols: SymbolNode[];
  selection: Range | null;
  cursorLine: number;
  messages: ChatMessage[];
  streaming: boolean;
  pendingScope: "auto" | "file" | "project";
  indexProgress: IndexProgressEvent | null;
  indexDone: boolean;
  /** Git repository info of the open project (null when not a git work tree). */
  gitInfo: GitRepoInfo | null;
  diagnosticsByPath: Record<string, DiagnosticInfo[]>;
  /** Project/directory keyword search dock (bottom of the files+editor columns). */
  searchOpen: boolean;
  searchQuery: string;
  /** Search scope: "" = whole project, otherwise a project-relative directory. */
  searchDir: string;
  searchCaseSensitive: boolean;
  searchResults: TextSearchMatch[];
  searchTruncated: boolean;
  searchFiles: number;
  searchLoading: boolean;
  searchError: string | null;
  runSearch: (query: string, dir?: string, caseSensitive?: boolean) => Promise<void>;
  setSearchDir: (dir: string) => void;
  closeSearch: () => void;
  /** Reference jump request: reveal and highlight after opening the file */
  revealRequest: { path: string; startLine: number; endLine: number } | null;
  /** LSP find-references / go-to-implementation results (right pane panel) */
  references: LocationRef[] | null;
  referencesFor: { path: string; line: number; kind?: "references" | "implementation" } | null;
  /** Active right-panel tab; result queries switch to "references" automatically */
  rightTab: RightTab;
  setRightTab: (tab: RightTab) => void;
  /** Session owning the current conversation (returned by the main process after the first
   * question, reused by subsequent ones) */
  currentSessionId: string | null;
  notes: CodeNote[];
  noteDraft: NoteDraft | null;
  theme: Theme;
  fonts: FontSettings;
  /** Editor tab strip: one scrolling row or wrapped rows (both compact). */
  tabLayout: TabLayout;
  setTabLayout: (layout: TabLayout) => void;
  /** Integrated terminal panel: open state, active project and shell state. */
  terminal: TerminalStatus;
  terminalConfig: TerminalConfig;
  setTerminalStatus: (status: TerminalStatus) => void;
  setTerminalConfig: (config: TerminalConfig) => void;
  setTerminalPanelHeight: (height: number) => void;
  syncTerminal: () => Promise<void>;
  syncTerminalConfig: () => Promise<void>;
  toggleTerminal: () => Promise<void>;
  /** App-level keyboard shortcuts (user configurable). */
  shortcuts: ShortcutMap;
  setShortcut: (action: ShortcutAction, value: ShortcutBinding) => void;
  resetShortcuts: () => void;
  /** Monaco render status (for settings diagnostics): "" | "ok" | "failed: …" */
  monacoStatus: string;
  /** Recent exceptions/notifications surfaced in the title bar (newest first). */
  notices: AppNotice[];
  reportNotice: (message: string, level?: NoticeLevel) => void;
  dismissNotice: (id: number) => void;
  clearNotices: () => void;

  openWorkspace: () => Promise<void>;
  /** Open a directory directly (startup restore) and load its saved tabs/scroll. */
  openWorkspaceAt: (dir: string, options?: { silent?: boolean }) => Promise<boolean>;
  /** Reopen the last project on launch and restore its reading state. */
  restoreReading: () => Promise<void>;
  /** Projects currently shown as tabs in the title bar. */
  projects: ProjectTab[];
  /** True while a project switch is in flight (tabs are briefly disabled). */
  workspaceSwitching: boolean;
  /** Remove a project tab; the last project cannot be removed. */
  closeProject: (rootPath: string) => Promise<void>;
  /** Flush the debounced reading-state save (app hide/quit). */
  flushReading: () => Promise<void>;
  loadTree: (relPath: string) => Promise<void>;
  toggleDir: (relPath: string) => Promise<void>;
  openFile: (relPath: string) => Promise<void>;
  /** Close an editor tab; the neighboring tab becomes active when the active one closes. */
  closeDoc: (relPath: string) => Promise<void>;
  /** Close every open tab at once. */
  closeAllDocs: () => Promise<void>;
  openFileAt: (relPath: string, startLine: number, endLine: number) => Promise<void>;
  /** If the target file is already open, only reveal (avoids re-reading it and losing scroll) */
  revealAt: (relPath: string, startLine: number, endLine: number) => void;
  refreshSymbols: () => Promise<void>;
  setSelection: (range: Range | null) => void;
  setCursorLine: (line: number) => void;
  setDocScrollTop: (relPath: string, top: number) => void;
  setPendingScope: (s: AppState["pendingScope"]) => void;
  ask: (question: string) => Promise<void>;
  abort: () => Promise<void>;
  findReferences: (relPath: string, position: { line: number; column: number }) => Promise<void>;
  goToImplementation: (relPath: string, position: { line: number; column: number }) => Promise<void>;
  clearReferences: () => void;
  newConversation: () => void;
  /** Restore a session from history replay: later questions reuse that pi session context */
  resumeSession: (sessionId: string, messages: ChatMessage[]) => void;
  /** Drop a deleted session from the live panel and every cached project conversation */
  forgetSession: (sessionId: string) => void;
  handleStreamEvent: (e: ChatStreamEvent) => void;
  handleIndexProgress: (p: IndexProgressEvent) => void;
  handleDiagnosticsEvent: (path: string) => void;
  /** Apply batched on-disk changes to open tabs, the file tree, and stale panels. */
  handleWorkspaceChange: (batch: WorkspaceChanges) => void;
  /** Re-read one open document from disk, preserving its tab and scroll state. */
  reloadOpenDoc: (relPath: string) => Promise<void>;
  /** Safety net for missed watcher events (e.g. watch limits): re-read every open tab. */
  refreshOpenDocs: () => void;
  /** Re-read the open project's git repository info (branch/HEAD/dirty state). */
  refreshGitInfo: () => Promise<void>;
  /** Move an open tab after its file was renamed on disk. */
  renameOpenDoc: (oldPath: string, newPath: string) => Promise<void>;
  clearReveal: () => void;
  refreshNotes: () => Promise<void>;
  beginNoteFromSelection: () => void;
  beginNoteFromAnswer: (messageIndex: number) => void;
  /** Create a note draft directly from a Q&A pair (used by history replay). */
  beginNoteFromQa: (input: { question?: string; answer: string; anchor?: NoteAnchor }) => void;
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

let readingSaveTimer: ReturnType<typeof setTimeout> | null = null;

const NOTICE_LIMIT = 60;
let nextNoticeId = 0;

/**
 * Per-project conversation snapshot. Switching projects clears the live ask panel, so the
 * conversation is stashed here and restored when the user comes back to that project.
 */
interface ProjectChatSnapshot {
  messages: ChatMessage[];
  currentSessionId: string | null;
}

const chatByProject = new Map<string, ProjectChatSnapshot>();

function rememberChat(
  rootPath: string | null,
  messages: ChatMessage[],
  currentSessionId: string | null,
): void {
  if (!rootPath) return;
  chatByProject.set(rootPath, { messages, currentSessionId });
}

function cachedChat(rootPath: string): ProjectChatSnapshot {
  return chatByProject.get(rootPath) ?? { messages: [], currentSessionId: null };
}

/** Project owning a session id, so late stream events land in the right cached conversation. */
function projectOfSession(sessionId: string): string | undefined {
  for (const [rootPath, snapshot] of chatByProject) {
    if (snapshot.currentSessionId === sessionId) return rootPath;
  }
  return undefined;
}


function readingSnapshot(state: AppState): {
  openFiles: string[];
  activeFile: string;
  scrollTop: Record<string, number>;
} {
  const openFiles = state.openDocs.map((doc) => doc.path);
  const scrollTop: Record<string, number> = {};
  for (const path of openFiles) {
    const top = state.scrollTops[path];
    if (Number.isFinite(top) && top > 0) scrollTop[path] = Math.round(top);
  }
  return { openFiles, activeFile: state.currentDoc?.path ?? "", scrollTop };
}

let readingSaveChain: Promise<void> = Promise.resolve();

function persistReadingState(get: () => AppState): Promise<void> {
  const state = get();
  const rootPath = state.rootPath;
  if (!rootPath) return Promise.resolve();
  const snapshot = readingSnapshot(state);
  // Serialize writes so a slower earlier snapshot can never overwrite a newer one.
  readingSaveChain = readingSaveChain
    .catch(() => {})
    .then(() => window.guanzhao.reading.save(rootPath, snapshot))
    .catch(() => {
      /* Reading state is a convenience; never surface persistence failures */
    });
  return readingSaveChain;
}

function scheduleReadingSave(get: () => AppState): void {
  if (readingSaveTimer) clearTimeout(readingSaveTimer);
  readingSaveTimer = setTimeout(() => {
    readingSaveTimer = null;
    void persistReadingState(get);
  }, 250);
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

interface StreamOutcome {
  messages: ChatMessage[];
  /** True once the turn settled (no further events will arrive) */
  settled: boolean;
  /** Current assistant content, persisted when the turn settled */
  content: string;
}

/**
 * Apply one stream event to a conversation's message list without touching the store, so the
 * same logic can update either the active panel or another project's cached conversation.
 */
function applyStreamEvent(messages: ChatMessage[], e: ChatStreamEvent): StreamOutcome | null {
  const last = messages[messages.length - 1];
  if (!last || last.role !== "assistant") return null;
  const clone = [...messages];
  const updated: ChatMessage = { ...last };
  const now = Date.now();
  const previousKind = updated.lastEventKind;
  let settled = false;
  switch (e.kind) {
    case "text_delta":
      // Text arrives block by block (with thinking/tool calls in between); a new block must
      // start on its own line, otherwise a leading `#`/list/table is glued to the previous
      // paragraph and never renders as a block-level element.
      updated.content += blockSeparator(previousKind, updated.content, e.delta) + e.delta;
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
    case "settled":
      if (e.aborted && !updated.content.trim()) updated.content = "（已中止）";
      updated.aborted = e.aborted;
      updated.finishedAt = now;
      updated.durationMs = now - (updated.startedAt ?? now);
      settled = true;
      break;
    case "error":
      updated.content += `\n\n> ⚠️ ${e.message}`;
      updated.error = true;
      updated.lastEventAt = now;
      break;
  }
  if (settled) {
    clone[clone.length - 1] = updated;
    return { messages: clone, settled: true, content: updated.content };
  }
  updated.lastEventKind = e.kind;
  clone[clone.length - 1] = updated;
  return { messages: clone, settled: false, content: updated.content };
}

export const useApp = create<AppState>((set, get) => ({
  rootPath: null,
  rootName: null,
  projects: cachedProjects().projects,
  workspaceSwitching: false,
  treeCache: {},
  expanded: {},
  openDocs: [],
  scrollTops: {},
  currentDoc: null,
  currentSymbols: [],
  selection: null,
  cursorLine: 0,
  messages: [],
  streaming: false,
  pendingScope: "auto",
  notices: [],
  indexProgress: null,
  indexDone: false,
  gitInfo: null,
  diagnosticsByPath: {},
  searchOpen: false,
  searchQuery: "",
  searchDir: "",
  searchCaseSensitive: false,
  searchResults: [],
  searchTruncated: false,
  searchFiles: 0,
  searchLoading: false,
  searchError: null,
  revealRequest: null,
  references: null,
  referencesFor: null,
  rightTab: "files",
  currentSessionId: null,
  notes: [],
  noteDraft: null,
  theme: cachedTheme(),
  fonts: cachedFonts(),
  terminal: { open: false, rootPath: "", running: false, panelHeight: 260 },
  terminalConfig: DEFAULT_TERMINAL_CONFIG,
  tabLayout: cachedTabLayout(),
  shortcuts: cachedShortcuts(),
  monacoStatus: "",

  reportNotice: (message, level = "error") => {
    const text = message.trim();
    if (!text) return;
    set((s) => {
      // Repeats of the same message collapse into a single row so a recurring background
      // failure (e.g. a cancelled request) cannot flood the list.
      const previous = s.notices.find((n) => n.message === text);
      const notice: AppNotice = {
        id: ++nextNoticeId,
        level,
        message: text,
        at: Date.now(),
        count: (previous?.count ?? 0) + 1,
      };
      return {
        notices: [notice, ...s.notices.filter((n) => n.message !== text)].slice(0, NOTICE_LIMIT),
      };
    });
  },

  dismissNotice: (id) => set((s) => ({ notices: s.notices.filter((n) => n.id !== id) })),

  clearNotices: () => set({ notices: [] }),

  openWorkspace: async () => {
    await get().openWorkspaceAt("");
  },

  openWorkspaceAt: async (dir, options) => {
    if (get().workspaceSwitching) return false;
    const silent = options?.silent === true;
    set({ workspaceSwitching: true });
    try {
      await get().flushReading();
      rememberChat(get().rootPath, get().messages, get().currentSessionId);
      if (get().streaming && get().currentSessionId) {
        try {
          await window.guanzhao.chat.abort(get().currentSessionId!);
        } catch {
          /* The old conversation cannot outlive its project switch. */
        }
      }
      const { rootPath, name } = await window.guanzhao.workspace.open(dir);
      const epoch = ++workspaceEpoch;
      nextOpenOrder = 0;
      latestOpenRequest = 0;
      openOrderByPath.clear();
      docChangeSeq.clear();

      const chat = cachedChat(rootPath);
      const previous = get().projects;
      const projects = previous.some((project) => project.rootPath === rootPath)
        ? previous.map((project) => (project.rootPath === rootPath ? { rootPath, name } : project))
        : [...previous, { rootPath, name }];
      saveProjects(projects, rootPath);

      set({
        rootPath,
        rootName: name,
        projects,
        treeCache: {},
        expanded: { "": true },
        indexProgress: null,
        indexDone: false,
        gitInfo: null,
        diagnosticsByPath: {},
        openDocs: [],
        scrollTops: {},
        currentDoc: null,
        currentSymbols: [],
        messages: chat.messages,
        currentSessionId: chat.currentSessionId,
        streaming: false,
        notes: [],
        noteDraft: null,
        selection: null,
        cursorLine: 0,
        revealRequest: null,
        references: null,
        referencesFor: null,
        searchOpen: false,
        searchQuery: "",
        searchDir: "",
        searchResults: [],
        searchTruncated: false,
        searchFiles: 0,
        searchLoading: false,
        searchError: null,
      });
      searchEpoch += 1;
      void get().refreshGitInfo();

      // After a restart the in-memory cache is empty: replay the project's last session so the
      // ask panel opens on the same thread instead of a blank conversation.
      if (!chatByProject.has(rootPath)) {
        const storedSession = cachedSessionFor(rootPath);
        if (storedSession) {
          try {
            const restored = messagesFromReplay(await window.guanzhao.chat.replay(storedSession));
            if (epoch !== workspaceEpoch) return false;
            if (restored.length > 0) {
              set({ messages: restored, currentSessionId: storedSession });
              rememberChat(rootPath, restored, storedSession);
            } else {
              saveSessionFor(rootPath, null);
            }
          } catch {
            /* Deleted or unreadable session: forget it and start fresh. */
            saveSessionFor(rootPath, null);
          }
        }
      }

      let saved: ReadingProjectState = { openFiles: [], activeFile: "", scrollTop: {} };
      try {
        saved = await window.guanzhao.reading.state(rootPath);
      } catch {
        /* A missing/corrupt state file just means a fresh reading session */
      }
      await Promise.all([get().loadTree(""), get().refreshNotes()]);
      if (epoch !== workspaceEpoch) return false;
      const docs = (
        await Promise.all(
          (saved.openFiles ?? []).map(async (path) => {
            try {
              return await window.guanzhao.workspace.readFile(path);
            } catch {
              return null;
            }
          }),
        )
      ).filter((doc): doc is TextDocument => doc !== null);
      if (epoch !== workspaceEpoch) return false;
      const active =
        docs.find((doc) => doc.path === saved.activeFile) ?? docs[docs.length - 1] ?? null;
      docs.forEach((doc, index) => openOrderByPath.set(doc.path, index + 1));
      nextOpenOrder = docs.length;
      set({
        openDocs: docs,
        scrollTops: saved.scrollTop ?? {},
        currentDoc: active,
        currentSymbols: [],
        selection: null,
        cursorLine: 0,
        revealRequest: null,
      });
      void persistReadingState(get);
      if (active) await get().refreshSymbols();
      return true;
    } catch (err) {
      if (!silent && !isCancellationReason(err)) {
        get().reportNotice((err as Error).message);
      }
      return false;
    } finally {
      if (get().workspaceSwitching) set({ workspaceSwitching: false });
    }
  },

  closeProject: async (rootPath) => {
    const { projects, rootPath: activeRoot } = get();
    if (projects.length <= 1) return;
    const index = projects.findIndex((project) => project.rootPath === rootPath);
    if (index < 0) return;
    if (rootPath === activeRoot) {
      const fallback = projects[index + 1] ?? projects[index - 1];
      if (!fallback) return;
      const opened = await get().openWorkspaceAt(fallback.rootPath);
      if (!opened) return;
    }
    const remaining = get().projects.filter((project) => project.rootPath !== rootPath);
    saveProjects(remaining, get().rootPath);
    chatByProject.delete(rootPath);
    saveSessionFor(rootPath, null);
    set({ projects: remaining });
    try {
      await window.guanzhao.terminal.dispose(rootPath);
    } catch {
      /* the terminal's process may already be gone */
    }
  },

  restoreReading: async () => {
    try {
      const stored = cachedProjects();
      const candidates: string[] = [];
      if (stored.active) candidates.push(stored.active);
      for (const project of stored.projects) {
        if (!candidates.includes(project.rootPath)) candidates.push(project.rootPath);
      }
      for (const root of candidates) {
        if (await get().openWorkspaceAt(root, { silent: candidates.length > 1 })) return;
      }
      // Backward compatibility: older builds only persisted one last project in Go prefs.
      const last = await window.guanzhao.reading.lastProject();
      if (last && !candidates.includes(last)) {
        if (await get().openWorkspaceAt(last, { silent: true })) return;
      }
      if (candidates.length > 0) {
        get().reportNotice("无法恢复上次打开的项目，请从标题栏重新打开", "warn");
      }
    } catch (err) {
      get().reportNotice(`恢复上次项目失败：${(err as Error).message}`);
    }
  },

  flushReading: async () => {
    if (readingSaveTimer) {
      clearTimeout(readingSaveTimer);
      readingSaveTimer = null;
    }
    await persistReadingState(get);
  },

  loadTree: async (relPath: string) => {
    const epoch = workspaceEpoch;
    const nodes = await window.guanzhao.workspace.getTree(relPath);
    if (epoch !== workspaceEpoch) return;
    set((s) => ({ treeCache: { ...s.treeCache, [relPath]: nodes } }));
  },

  toggleDir: async (relPath: string) => {
    const { expanded, treeCache, loadTree } = get();
    const next = !expanded[relPath];
    set({ expanded: { ...expanded, [relPath]: next } });
    if (next && !treeCache[relPath]) await loadTree(relPath);
  },

  openFile: async (relPath: string) => {
    latestOpenRequest += 1;
    const existing = get().openDocs.find((doc) => doc.path === relPath);
    if (existing) {
      if (get().currentDoc?.path === relPath) return;
      set({
        currentDoc: existing,
        selection: null,
        cursorLine: 0,
        revealRequest: null,
      });
      void persistReadingState(get);
      await get().refreshSymbols();
      return;
    }
    const request = latestOpenRequest;
    const epoch = workspaceEpoch;
    if (!openOrderByPath.has(relPath)) {
      openOrderByPath.set(relPath, ++nextOpenOrder);
    }
    try {
      const doc = await window.guanzhao.workspace.readFile(relPath);
      // A workspace switch while the read was in flight: drop the stale result.
      if (epoch !== workspaceEpoch) return;
      const shouldActivate = request === latestOpenRequest;
      set((s) => {
        const openDocs = s.openDocs.some((d) => d.path === relPath)
          ? s.openDocs
          : [...s.openDocs, doc].sort(
              (a, b) =>
                (openOrderByPath.get(a.path) ?? 0) - (openOrderByPath.get(b.path) ?? 0),
            );
        if (!shouldActivate) return { openDocs };
        return {
          openDocs,
          currentDoc: doc,
          selection: null,
          cursorLine: 0,
          revealRequest: null,
        };
      });
      void persistReadingState(get);
      if (shouldActivate) await get().refreshSymbols();
    } catch (err) {
      // The reference may be a model hallucination or a deleted file: surface a visible
      // error instead of an unhandled rejection
      get().reportNotice(`无法打开 ${relPath}：${(err as Error).message}`);
    }
  },

  closeDoc: async (relPath: string) => {
    const { openDocs, currentDoc } = get();
    const index = openDocs.findIndex((doc) => doc.path === relPath);
    if (index < 0) return;
    openOrderByPath.delete(relPath);
    const nextDocs = openDocs.filter((doc) => doc.path !== relPath);
    if (currentDoc?.path !== relPath) {
      set({ openDocs: nextDocs });
      return;
    }
    const nextActive = nextDocs[index] ?? nextDocs[index - 1] ?? null;
    set({
      openDocs: nextDocs,
      currentDoc: nextActive,
      currentSymbols: [],
      selection: null,
      cursorLine: 0,
      revealRequest: null,
    });
    void persistReadingState(get);
    if (nextActive) await get().refreshSymbols();
  },

  closeAllDocs: async () => {
    const { openDocs } = get();
    if (openDocs.length === 0) return;
    openOrderByPath.clear();
    nextOpenOrder = 0;
    set({
      openDocs: [],
      currentDoc: null,
      currentSymbols: [],
      selection: null,
      cursorLine: 0,
      revealRequest: null,
      references: null,
      referencesFor: null,
      noteDraft: null,
    });
    void persistReadingState(get);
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
    const epoch = workspaceEpoch;
    try {
      const symbols = await window.guanzhao.outline.getSymbols(doc.path);
      // Ignore a slow response after the user switched tabs/projects, closed the file,
      // or the document was reloaded from disk in the meantime.
      if (epoch !== workspaceEpoch || get().currentDoc !== doc) return;
      set({ currentSymbols: symbols });
    } catch {
      if (epoch === workspaceEpoch && get().currentDoc === doc) {
        set({ currentSymbols: [] });
      }
    }
  },

  setSelection: (range) => set({ selection: range }),
  setCursorLine: (line) => set({ cursorLine: line }),
  setDocScrollTop: (relPath, top) => {
    if (get().scrollTops[relPath] === top) return;
    set((state) => {
      const scrollTops = { ...state.scrollTops };
      if (top > 0) scrollTops[relPath] = Math.round(top);
      else delete scrollTops[relPath];
      return { scrollTops };
    });
    scheduleReadingSave(get);
  },
  setPendingScope: (s) => set({ pendingScope: s }),

  runSearch: async (query, dir, caseSensitive) => {
    const text = query.trim();
    const targetDir = dir ?? get().searchDir;
    const sensitive = caseSensitive ?? get().searchCaseSensitive;
    const epoch = ++searchEpoch;
    if (!text) {
      set({
        searchOpen: false,
        searchQuery: query,
        searchDir: targetDir,
        searchCaseSensitive: sensitive,
        searchResults: [],
        searchTruncated: false,
        searchFiles: 0,
        searchLoading: false,
        searchError: null,
      });
      return;
    }
    const workspace = workspaceEpoch;
    set({
      searchOpen: true,
      searchQuery: query,
      searchDir: targetDir,
      searchCaseSensitive: sensitive,
      searchLoading: true,
      searchError: null,
    });
    try {
      const result = await window.guanzhao.workspace.searchText(targetDir, text, sensitive, 500);
      if (epoch !== searchEpoch || workspace !== workspaceEpoch) return;
      set({
        searchResults: result.matches,
        searchTruncated: result.truncated,
        searchFiles: result.files,
        searchLoading: false,
      });
    } catch (err) {
      if (epoch !== searchEpoch || workspace !== workspaceEpoch) return;
      set({
        searchResults: [],
        searchTruncated: false,
        searchFiles: 0,
        searchLoading: false,
        searchError: (err as Error).message,
      });
    }
  },

  setSearchDir: (dir) => {
    set({ searchDir: dir, searchOpen: true });
    const { searchQuery, searchCaseSensitive } = get();
    if (searchQuery.trim()) void get().runSearch(searchQuery, dir, searchCaseSensitive);
  },

  closeSearch: () => set({ searchOpen: false, searchLoading: false }),

  ask: async (question: string) => {
    const { currentDoc, selection, currentSymbols, pendingScope, messages, streaming } = get();
    if (!question.trim() || streaming) return;

    let scope: AskScope;
    if (pendingScope === "project") {
      scope = { type: "project", workspaceId: get().rootPath ?? "" };
    } else if (pendingScope === "file" || !currentDoc) {
      if (!currentDoc) {
        get().reportNotice("请先打开一个文件，或选择'整个项目'作用域", "info");
        return;
      }
      scope = { type: "file", path: currentDoc.path };
    } else if (selection) {
      scope = { type: "block", path: currentDoc.path, range: selection };
    } else {
      const sym = findEnclosingSymbol(currentSymbols, {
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
    const askRoot = get().rootPath;
    const epoch = workspaceEpoch;
    const now = Date.now();
    const nextMessages: ChatMessage[] = [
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
    ];
    set({ messages: nextMessages, streaming: true });
    rememberChat(askRoot, nextMessages, get().currentSessionId);
    try {
      const result = await window.guanzhao.chat.ask({ sessionId, scope, question });
      if (epoch === workspaceEpoch && get().rootPath === askRoot) {
        set({ currentSessionId: result.sessionId });
        saveSessionFor(askRoot, result.sessionId);
        rememberChat(askRoot, get().messages, result.sessionId);
        return;
      }
      // The user switched away before the main process replied: attribute the session to the
      // project that asked, not to the project that happens to be active now.
      if (askRoot) {
        saveSessionFor(askRoot, result.sessionId);
        const snapshot = chatByProject.get(askRoot);
        if (snapshot) chatByProject.set(askRoot, { ...snapshot, currentSessionId: result.sessionId });
      }
    } catch (err) {
      // The main process may already push an error event to the renderer, so this can
      // duplicate; only fill in a fallback notice for an empty assistant message
      if (epoch !== workspaceEpoch || get().rootPath !== askRoot) return;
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
        return { messages: next, streaming: false };
      });
      rememberChat(askRoot, get().messages, get().currentSessionId);
    }
  },

  abort: async () => {
    const sessionId = get().currentSessionId;
    if (!sessionId) return;
    try {
      await window.guanzhao.chat.abort(sessionId);
    } catch (err) {
      get().reportNotice(`中止失败：${(err as Error).message}`);
    }
  },

  findReferences: async (relPath, position) => {
    const epoch = workspaceEpoch;
    try {
      const refs = await window.guanzhao.lsp.references(relPath, position);
      // A project switch while the request was in flight: the old project's references
      // must not overwrite the freshly cleared panel.
      if (epoch !== workspaceEpoch) return;
      set({
        references: refs,
        referencesFor: { path: relPath, line: position.line, kind: "references" },
        rightTab: "references",
      });
    } catch (err) {
      if (epoch !== workspaceEpoch) return;
      set({
        references: [],
        referencesFor: { path: relPath, line: position.line, kind: "references" },
      });
      get().reportNotice(`查找引用失败：${(err as Error).message}`);
    }
  },

  goToImplementation: async (relPath, position) => {
    const epoch = workspaceEpoch;
    try {
      const impls = await window.guanzhao.lsp.implementation(relPath, position);
      // A project switch while the request was in flight: never navigate into the old project.
      if (epoch !== workspaceEpoch) return;
      if (impls.length === 0) {
        get().reportNotice("未找到实现（当前符号或语言服务器不支持）");
        return;
      }
      if (impls.length === 1) {
        const target = impls[0];
        await get().openFileAt(target.path, target.range.start.line, target.range.end.line);
        return;
      }
      // Several implementations (e.g. a Go/Java interface): list them in the right panel.
      set({
        references: impls,
        referencesFor: { path: relPath, line: position.line, kind: "implementation" },
        rightTab: "references",
      });
    } catch (err) {
      if (epoch !== workspaceEpoch) return;
      get().reportNotice(`转到实现失败：${(err as Error).message}`);
    }
  },

  setRightTab: (tab) => set({ rightTab: tab }),

  clearReferences: () => set({ references: null, referencesFor: null }),

  newConversation: () => {
    if (get().streaming) return;
    set({ messages: [], currentSessionId: null });
    rememberChat(get().rootPath, [], null);
    saveSessionFor(get().rootPath, null);
  },

  resumeSession: (sessionId, messages) => {
    if (get().streaming) return;
    set({ currentSessionId: sessionId, messages });
    rememberChat(get().rootPath, messages, sessionId);
    saveSessionFor(get().rootPath, sessionId);
  },

  forgetSession: (sessionId) => {
    for (const [rootPath, snapshot] of chatByProject) {
      if (snapshot.currentSessionId === sessionId) {
        chatByProject.set(rootPath, { messages: [], currentSessionId: null });
        saveSessionFor(rootPath, null);
      }
    }
    if (get().currentSessionId === sessionId) {
      set({ messages: [], currentSessionId: null, streaming: false });
      saveSessionFor(get().rootPath, null);
    }
  },

  handleStreamEvent: (e) => {
    const state = get();
    const owner = projectOfSession(e.sessionId);
    // Events can trail the abort triggered by a project switch. Keep them in the project that
    // owns the session instead of overwriting the newly active project's conversation. The
    // `owner === undefined` case covers the first event of an ask whose session id has not
    // reached the renderer yet.
    const active =
      e.sessionId === state.currentSessionId || (owner === undefined && state.streaming);
    if (active) {
      const outcome = applyStreamEvent(state.messages, e);
      if (!outcome) return;
      set({ messages: outcome.messages, streaming: !outcome.settled });
      rememberChat(state.rootPath, outcome.messages, state.currentSessionId);
      if (outcome.settled && outcome.content.trim()) {
        void window.guanzhao.chat.saveAssistant(e.sessionId, outcome.content);
      }
      return;
    }
    if (!owner) return;
    const snapshot = chatByProject.get(owner);
    if (!snapshot) return;
    const outcome = applyStreamEvent(snapshot.messages, e);
    if (!outcome) return;
    chatByProject.set(owner, { ...snapshot, messages: outcome.messages });
    if (outcome.settled && outcome.content.trim()) {
      void window.guanzhao.chat.saveAssistant(e.sessionId, outcome.content);
    }
  },

  handleIndexProgress: (p) => {
    if (p.error) {
      // Either the lexical or vector phase can fail; report uniformly (leaves an
      // already-ready indexDone state untouched)
      set({ indexProgress: p });
      get().reportNotice(`索引失败：${p.error}`);
      return;
    }
    // Dependency-source indexing shows in the topbar but never flips the
    // project's indexDone state.
    if (p.source?.startsWith("dep:")) {
      set({ indexProgress: p });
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
    const epoch = workspaceEpoch;
    void window.guanzhao.lsp
      .diagnostics(path)
      .then((diags) => {
        // Drop a response that resolves after the project already switched: otherwise the
        // previous project's diagnostics leak into the new project's Problems panel.
        if (epoch !== workspaceEpoch) return;
        set((s) => ({ diagnosticsByPath: { ...s.diagnosticsByPath, [path]: diags } }));
      })
      .catch(() => {
        /* Diagnostics are best-effort; a cancelled/failed request must not surface as an app error */
      });
  },

  handleWorkspaceChange: (batch) => {
    const rootPath = get().rootPath;
    if (!rootPath || batch.rootPath !== rootPath || batch.changes.length === 0) return;
    const dirs = new Set<string>();
    const tasks: Promise<void>[] = [];
    let ignoreRulesChanged = false;

    for (const change of batch.changes) {
      if (change.path === ".gitignore") ignoreRulesChanged = true;
      if (change.op !== "write") {
        dirs.add(parentDir(change.path));
        if (change.op === "rename" && change.oldPath) dirs.add(parentDir(change.oldPath));
      }

      if (change.isDir) {
        if (change.op === "remove") {
          const prefix = `${change.path}/`;
          for (const doc of get().openDocs) {
            if (doc.path.startsWith(prefix)) tasks.push(get().closeDoc(doc.path));
          }
        } else if (change.op === "rename" && change.oldPath) {
          const prefix = `${change.oldPath}/`;
          for (const doc of get().openDocs) {
            if (!doc.path.startsWith(prefix)) continue;
            const nextPath = `${change.path}/${doc.path.slice(prefix.length)}`;
            tasks.push(get().renameOpenDoc(doc.path, nextPath));
          }
        }
        continue;
      }

      if (change.op === "remove") {
        if (get().referencesFor?.path === change.path) get().clearReferences();
        if (get().openDocs.some((doc) => doc.path === change.path)) {
          tasks.push(get().closeDoc(change.path));
        }
      } else if (change.op === "rename" && change.oldPath) {
        tasks.push(get().renameOpenDoc(change.oldPath, change.path));
      } else {
        tasks.push(get().reloadOpenDoc(change.path));
      }
    }

    if (ignoreRulesChanged) {
      const loaded = Object.keys(get().treeCache);
      set({ treeCache: {} });
      for (const dir of new Set(["", ...loaded])) {
        if (dir === "" || get().expanded[dir]) void get().loadTree(dir);
      }
    } else if (dirs.size > 0) {
      set((s) => {
        const treeCache = { ...s.treeCache };
        for (const dir of dirs) delete treeCache[dir];
        return { treeCache };
      });
      for (const dir of dirs) {
        if (dir === "" || get().expanded[dir]) void get().loadTree(dir);
      }
    }

    void Promise.all(tasks);
  },

  reloadOpenDoc: async (relPath) => {
    if (!get().openDocs.some((doc) => doc.path === relPath)) return;
    const epoch = workspaceEpoch;
    const seq = (docChangeSeq.get(relPath) ?? 0) + 1;
    docChangeSeq.set(relPath, seq);
    try {
      const doc = await window.guanzhao.workspace.readFile(relPath);
      if (epoch !== workspaceEpoch || docChangeSeq.get(relPath) !== seq) return;
      const current = get().openDocs.find((item) => item.path === relPath);
      if (!current) return;
      if (current.text === doc.text && current.truncated === doc.truncated) return;
      set((s) => ({
        openDocs: s.openDocs.map((item) => (item.path === relPath ? doc : item)),
        currentDoc: s.currentDoc?.path === relPath ? doc : s.currentDoc,
      }));
      // Reference positions belong to the old text; the user can query again.
      if (get().referencesFor?.path === relPath) get().clearReferences();
      if (get().currentDoc?.path === relPath) await get().refreshSymbols();
    } catch {
      /* A delete/atomic-save may briefly unlink the path; the remove event handles it. */
    }
  },

  refreshOpenDocs: () => {
    // Project switching will re-read every tab from the new root anyway.
    if (get().workspaceSwitching) return;
    for (const doc of get().openDocs) void get().reloadOpenDoc(doc.path);
  },

  refreshGitInfo: async () => {
    const rootPath = get().rootPath;
    if (!rootPath) return;
    const epoch = workspaceEpoch;
    try {
      const gitInfo = await window.guanzhao.workspace.gitInfo();
      if (epoch !== workspaceEpoch || get().rootPath !== rootPath) return;
      set({ gitInfo });
    } catch {
      if (epoch !== workspaceEpoch) return;
      set({ gitInfo: null });
    }
  },

  renameOpenDoc: async (oldPath, newPath) => {
    if (oldPath === newPath) {
      await get().reloadOpenDoc(newPath);
      return;
    }
    const wasOpen = get().openDocs.some((doc) => doc.path === oldPath);
    if (!wasOpen) {
      await get().reloadOpenDoc(newPath);
      return;
    }
    const epoch = workspaceEpoch;
    const seq = (docChangeSeq.get(newPath) ?? 0) + 1;
    docChangeSeq.set(newPath, seq);
    try {
      const doc = await window.guanzhao.workspace.readFile(newPath);
      if (epoch !== workspaceEpoch || docChangeSeq.get(newPath) !== seq) return;
      let renamed = false;
      set((s) => {
        const index = s.openDocs.findIndex((item) => item.path === oldPath);
        if (index < 0) return {};
        renamed = true;
        const openDocs = s.openDocs.map((item) => (item.path === oldPath ? doc : item));
        const duplicate = openDocs.findIndex((item) => item.path === newPath && item !== doc);
        if (duplicate >= 0) openDocs.splice(duplicate, 1);
        const scrollTops = { ...s.scrollTops };
        if (scrollTops[oldPath] !== undefined) {
          scrollTops[newPath] = scrollTops[oldPath];
          delete scrollTops[oldPath];
        }
        const diagnosticsByPath = { ...s.diagnosticsByPath };
        if (diagnosticsByPath[oldPath]) {
          diagnosticsByPath[newPath] = diagnosticsByPath[oldPath];
          delete diagnosticsByPath[oldPath];
        }
        return {
          openDocs,
          currentDoc:
            s.currentDoc?.path === oldPath || s.currentDoc?.path === newPath ? doc : s.currentDoc,
          scrollTops,
          diagnosticsByPath,
          referencesFor:
            s.referencesFor?.path === oldPath
              ? { ...s.referencesFor, path: newPath }
              : s.referencesFor,
        };
      });
      if (!renamed) return;
      const order = openOrderByPath.get(oldPath);
      if (order !== undefined) {
        openOrderByPath.delete(oldPath);
        openOrderByPath.set(newPath, order);
      }
      void persistReadingState(get);
      if (get().currentDoc?.path === newPath) await get().refreshSymbols();
    } catch {
      /* The new path may not be readable yet; a later event will retry. */
    }
  },

  clearReveal: () => set({ revealRequest: null }),

  refreshNotes: async () => {
    const rootPath = get().rootPath;
    if (!rootPath) {
      set({ notes: [] });
      return;
    }
    try {
      const notes = await window.guanzhao.notes.list();
      if (get().rootPath !== rootPath) return;
      set({ notes });
    } catch (err) {
      get().reportNotice((err as Error).message);
    }
  },

  beginNoteFromSelection: () => {
    const { currentDoc, selection, cursorLine, currentSymbols } = get();
    if (!currentDoc) {
      get().reportNotice("请先打开一个文件再添加笔记", "info");
      return;
    }
    let start = selection?.start.line ?? cursorLine;
    let end = selection?.end.line ?? cursorLine;
    if (!selection) {
      const sym = findEnclosingSymbol(currentSymbols, {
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
    get().beginNoteFromQa({ question: msg.question, answer: msg.content, anchor: msg.anchor });
  },

  beginNoteFromQa: ({ question, answer, anchor }) => {
    if (!answer.trim()) return;
    set({
      noteDraft: {
        mode: "create",
        anchor,
        title: (question || "关于所选代码的问答").slice(0, 60),
        body: answer,
        tags: "",
        question,
        answer,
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
      get().reportNotice((err as Error).message);
    }
  },

  deleteNote: async (id) => {
    try {
      await window.guanzhao.notes.remove(id);
      await get().refreshNotes();
    } catch (err) {
      get().reportNotice((err as Error).message);
    }
  },

  setTheme: (theme) => {
    applyTheme(theme);
    set({ theme });
    void window.guanzhao.settings.setTheme(theme).catch(() => undefined);
  },

  setTabLayout: (tabLayout) => {
    saveTabLayout(tabLayout);
    set({ tabLayout });
  },

  setShortcut: (action, value) => {
    const shortcuts = { ...get().shortcuts, [action]: value };
    saveShortcuts(shortcuts);
    set({ shortcuts });
  },

  resetShortcuts: () => {
    const shortcuts = defaultShortcuts();
    saveShortcuts(shortcuts);
    set({ shortcuts });
  },

  setTerminalStatus: (terminal) => set({ terminal }),

  setTerminalConfig: (terminalConfig) => set({ terminalConfig }),

  setTerminalPanelHeight: (height) =>
    set((state) => ({ terminal: { ...state.terminal, panelHeight: height } })),

  syncTerminal: async () => {
    try {
      set({ terminal: await window.guanzhao.terminal.status() });
    } catch {
      /* keep the last known state */
    }
  },

  syncTerminalConfig: async () => {
    try {
      set({ terminalConfig: await window.guanzhao.settings.terminalConfig() });
    } catch {
      /* keep the default configuration */
    }
  },

  toggleTerminal: async () => {
    if (!get().rootPath) {
      get().reportNotice("请先打开一个项目，再使用终端", "info");
      return;
    }
    try {
      set({ terminal: await window.guanzhao.terminal.toggle() });
    } catch (err) {
      const message = (err as Error).message || "终端启动失败";
      if (message.includes("cancelled")) return;
      get().reportNotice(message);
      await get().syncTerminal();
    }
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
        sidebar: fonts.sidebar,
        editor: fonts.editor,
        chat: fonts.chat,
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
