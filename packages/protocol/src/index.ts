/**
 * Domain types and IPC contract shared by main and renderer (zod schemas + inferred types).
 * Every piece of data crossing the main/renderer boundary must be declared here.
 */
import { z } from "zod";

// ---------------------------------------------------------------- Base structures

export const PositionSchema = z.object({
  /** 0-based */
  line: z.number().int().nonnegative(),
  /** 0-based */
  column: z.number().int().nonnegative(),
});
export type Position = z.infer<typeof PositionSchema>;

export const RangeSchema = z.object({ start: PositionSchema, end: PositionSchema });
export type Range = z.infer<typeof RangeSchema>;

export const FileNodeSchema = z.object({
  name: z.string(),
  /** Path relative to the project root, using '/' as separator */
  path: z.string(),
  kind: z.enum(["file", "directory"]),
  size: z.number().optional(),
  language: z.string().optional(),
});
export type FileNode = z.infer<typeof FileNodeSchema>;

export const TextDocumentSchema = z.object({
  path: z.string(),
  text: z.string(),
  language: z.string(),
  /** Whether the file was truncated because it is too large */
  truncated: z.boolean().default(false),
});
export type TextDocument = z.infer<typeof TextDocumentSchema>;

/** One line hit from a keyword search over the project or a directory. */
export interface TextSearchMatch {
  /** Project-relative path */
  path: string;
  /** 0-based line number */
  line: number;
  /** 0-based column of the first match on the line */
  column: number;
  /** Full line text (without line terminator) */
  text: string;
}

export interface TextSearchResult {
  matches: TextSearchMatch[];
  /** True when the result hit the max-results or scanned-file limit */
  truncated: boolean;
  /** Number of text files scanned */
  files: number;
}

/** One watched-file event; paths are project-relative and slash-separated. */
export interface FileChange {
  op: "create" | "write" | "remove" | "rename";
  path: string;
  oldPath?: string;
  isDir: boolean;
}

/** A coalesced batch of file events for one project root. */
export interface WorkspaceChanges {
  rootPath: string;
  changes: FileChange[];
}

/** One entry in a git repository's recent commit history. */
export interface GitCommit {
  hash: string;
  title: string;
}

/** Git repository info for the opened project (null when not a git work tree). */
export interface GitRepoInfo {
  /** Checked-out branch name (empty when HEAD is detached). */
  branch?: string;
  /** True when HEAD is not on a branch. */
  detached?: boolean;
  /** HEAD commit short hash. */
  commitHash?: string;
  /** HEAD commit subject (requires the git binary). */
  commitTitle?: string;
  /** Remote origin URL (empty when unset). */
  remoteUrl?: string;
  /** True when the work tree has uncommitted changes (requires git; undefined = unknown). */
  dirty?: boolean;
  /** Number of uncommitted entries (requires git). */
  dirtyFiles?: number;
  /** Most recent commits, newest first (requires git). */
  recentCommits?: GitCommit[];
}

// ---------------------------------------------------------------- Symbols (outline)

export const SymbolKindSchema = z.enum([
  "class",
  "interface",
  "function",
  "method",
  "struct",
  "enum",
  "variable",
  "block",
]);
export type SymbolKind = z.infer<typeof SymbolKindSchema>;

export interface SymbolNode {
  /** hash(path + fullRange) */
  id: string;
  kind: SymbolKind;
  name: string;
  /** Single-line signature (including modifiers/return type) */
  signature: string;
  /** Name range */
  range: Range;
  /** Full range including docstring/comments */
  fullRange: Range;
  children: SymbolNode[];
  language: string;
}

// ---------------------------------------------------------------- Settings (M3)

export interface LspServerStatus {
  languageId: string;
  displayName: string;
  command: string;
  found: boolean;
  active: boolean;
  installCmd: string;
  autoInstallable: boolean;
}

/** Chat model configuration (the API key is never returned in plaintext) */
export interface ProviderConfig {
  /** "anthropic" or "openai" (OpenAI-compatible endpoint) */
  kind: string;
  endpoint: string;
  model: string;
  contextWindow: number;
  /** Output token limit; 0 uses the provider-specific default */
  maxTokens: number;
  apiKeySet: boolean;
}

export interface ProviderConfigPatch {
  kind?: string;
  endpoint?: string;
  model?: string;
  contextWindow?: number;
  maxTokens?: number;
  /** Empty string = clear; omitted = keep unchanged */
  apiKey?: string | null;
}

export interface ProviderTestInput {
  kind: string;
  endpoint: string;
  model: string;
  apiKey?: string;
}

export interface TestResult {
  ok: boolean;
  message: string;
}

/** One reading region's fonts: English primary + Chinese fallback + size (empty/0 = default) */
export interface FontGroupConfig {
  english: string;
  chinese: string;
  /** Region font size in px; 0 = the region's default. */
  size: number;
}

/** Independently configurable regions: side panel, editor, chat/notes column. */
export interface FontConfig {
  sidebar: FontGroupConfig;
  editor: FontGroupConfig;
  chat: FontGroupConfig;
}

export interface FontGroupPatch {
  english?: string;
  chinese?: string;
  size?: number;
}

export interface FontConfigPatch {
  sidebar?: FontGroupPatch;
  editor?: FontGroupPatch;
  chat?: FontGroupPatch;
}

/** M4: pluggable context providers (built-in registry, can be toggled in settings) */
export interface ContextProviderInfo {
  id: string;
  displayName: string;
  description: string;
  enabled: boolean;
}

/** M4: vector search (OpenAI-compatible /embeddings endpoint) */
export type EmbeddingMode = "remote" | "managed-local";

export interface EmbeddingConfigView {
  enabled: boolean;
  /** "remote" uses the configured endpoint; "managed-local" supervises a local sidecar */
  mode: EmbeddingMode | string;
  endpoint: string;
  model: string;
  batchSize: number;
  /** Whether an API key is saved (never returned in plaintext) */
  apiKeySet: boolean;
  indexedChunks: number;
  totalChunks: number;
  building: boolean;
  /** Managed-local lifecycle: idle | installing | starting | ready | failed */
  runtimeState?: string;
  runtimeMessage?: string;
  runtimeDownloaded?: number;
  runtimeTotal?: number;
  /** Managed-local path overrides; empty means "use manifest.json / download". */
  runtimePath?: string;
  modelPath?: string;
  manifestPath?: string;
}

export interface EmbeddingConfigPatch {
  enabled?: boolean;
  mode?: EmbeddingMode | string;
  endpoint?: string;
  model?: string;
  batchSize?: number;
  runtimePath?: string;
  modelPath?: string;
  manifestPath?: string;
  /** Empty string = clear; omitted = keep unchanged */
  apiKey?: string | null;
}

export interface EmbeddingTestInput {
  mode?: EmbeddingMode | string;
  endpoint: string;
  model: string;
  /** Uses the saved key when left empty */
  apiKey?: string | null;
}

export interface EmbeddingTestResult {
  ok: boolean;
  dimensions?: number;
  message: string;
}

/** Integrated terminal configuration; empty values keep the plugin defaults. */
export interface TerminalConfig {
  /** Shell executable; empty runs the user's login shell. */
  shell: string;
  /** Font family list; empty uses the system monospaced font. */
  fontFamily: string;
  /** Font size in DIPs. */
  fontSize: number;
  /** "block" | "bar" | "underline" */
  cursor: string;
  /** Scrollback size in MB. */
  scrollbackMb: number;
  copyOnSelect: boolean;
  shellIntegration: boolean;
}

export interface TerminalConfigPatch {
  shell?: string;
  fontFamily?: string;
  fontSize?: number;
  cursor?: string;
  scrollbackMb?: number;
  copyOnSelect?: boolean;
  shellIntegration?: boolean;
}

/** Terminal panel state; changes arrive on terminal:changed. */
export interface TerminalStatus {
  open: boolean;
  rootPath: string;
  running: boolean;
  /** Height of the terminal pane in CSS pixels. */
  panelHeight: number;
}

/** The next VT stream for the renderer's xterm, base64 encoded. */
export interface TerminalFrame {
  data: string;
  reset: boolean;
  running: boolean;
  title: string;
}

export interface TerminalApi {
  status(): Promise<TerminalStatus>;
  /** Open the active project's terminal, or close the panel. */
  toggle(): Promise<TerminalStatus>;
  close(): Promise<TerminalStatus>;
  /** Start the active project's shell over. */
  restart(): Promise<TerminalStatus>;
  /** Close a project's shell when its tab closes. */
  dispose(rootPath: string): Promise<void>;
  /** Pull a project's next terminal frame. */
  read(rootPath: string): Promise<TerminalFrame>;
  /** Send keyboard input to a project's shell. */
  send(rootPath: string, data: string): Promise<void>;
  /** Tell a project's shell how many cells the renderer fits. */
  resize(rootPath: string, cols: number, rows: number): Promise<void>;
  /** Make the next frame start a project's renderer over. */
  reset(rootPath: string): Promise<void>;
  /** Persist the terminal pane's height. */
  setPanelHeight(height: number): Promise<void>;
  onChanged(cb: (status: TerminalStatus) => void): () => void;
}

export interface SettingsApi {
  /** UI theme: "light" | "dark" */
  theme(): Promise<string>;
  setTheme(theme: string): Promise<string>;
  /** Per-region fonts: empty string/0 means region default */
  fonts(): Promise<FontConfig>;
  saveFonts(patch: FontConfigPatch): Promise<FontConfig>;
  /** Max tool-call rounds (1–50) */
  maxToolRounds(): Promise<number>;
  saveMaxToolRounds(rounds: number): Promise<number>;
  lspStatus(): Promise<LspServerStatus[]>;
  /** Process PATH used to look up language servers (after login-shell merge). */
  pathEnv(): Promise<string>;
  installLsp(command: string): Promise<{ ok: boolean; output: string }>;
  providerConfig(): Promise<ProviderConfig>;
  saveProviderConfig(patch: ProviderConfigPatch): Promise<ProviderConfig>;
  testProvider(input: ProviderTestInput): Promise<TestResult>;
  rebuildIndex(): Promise<void>;
  contextProviders(): Promise<ContextProviderInfo[]>;
  setContextProvider(id: string, enabled: boolean): Promise<ContextProviderInfo[]>;
  embeddingConfig(): Promise<EmbeddingConfigView>;
  saveEmbeddingConfig(patch: EmbeddingConfigPatch): Promise<EmbeddingConfigView>;
  testEmbedding(input?: EmbeddingTestInput): Promise<EmbeddingTestResult>;
  rebuildEmbeddings(): Promise<void>;
  terminalConfig(): Promise<TerminalConfig>;
  saveTerminalConfig(patch: TerminalConfigPatch): Promise<TerminalConfig>;
  /** App-level dependency sources (name → local path), shared across projects. */
  dependencies(): Promise<DependencyConfig[]>;
  saveDependencies(list: DependencyConfig[]): Promise<DependencyConfig[]>;
  /** Current project's dependency config state (merged view + trust state). */
  projectDeps(): Promise<ProjectDepsView>;
  /** Writes the project's .guanzhao/deps.json. */
  saveProjectDeps(list: DependencyConfig[]): Promise<ProjectDepsView>;
  /** Records the user's trust decision for the project's deps.json. */
  trustProjectDeps(rootPath: string, trusted: boolean): Promise<ProjectDepsView>;
  /** Per-dependency lexical index stats (lazy-built, BM25 + symbols). */
  depIndexStats(): Promise<DepIndexStats[]>;
  /** Rebuilds one dependency's lexical index by name. */
  rebuildDepIndex(name: string): Promise<DepIndexStats[]>;
}

// ---------------------------------------------------------------- Dependency sources

/** One configured dependency source (name → local checkout path). */
export interface DependencyConfig {
  name: string;
  path: string;
}

/** One dependency source with runtime status (shown by settings / trust dialog). */
export interface DependencyView {
  name: string;
  path: string;
  /** "global" (app preferences) or "project" (.guanzhao/deps.json) */
  scope: string;
  /** Whether the path is an existing directory. */
  available: boolean;
}

/** Current project's dependency configuration state. */
export interface ProjectDepsView {
  rootPath: string;
  deps: DependencyView[];
  /** An unconfirmed .guanzhao/deps.json exists. */
  needsTrust: boolean;
  trusted: boolean;
}

/** Asks the renderer to confirm a project's deps.json (deps:trust event). */
export interface DepsTrustRequest {
  rootPath: string;
  deps: DependencyView[];
}

/** One dependency source's lexical index status (settings view). */
export interface DepIndexStats {
  name: string;
  path: string;
  files: number;
  symbols: number;
  chunks: number;
  building: boolean;
  /** false = not built yet (or empty). */
  indexed: boolean;
}

// ---------------------------------------------------------------- Notes / annotations (M4)

export const NoteAnchorSchema = z.object({
  /** Path relative to the workspace root */
  path: z.string(),
  /** 0-based, end-inclusive */
  startLine: z.number().int().nonnegative(),
  endLine: z.number().int().nonnegative(),
});
export type NoteAnchor = z.infer<typeof NoteAnchorSchema>;

export const CodeNoteSchema = z.object({
  id: z.string(),
  /** Omitted means a project-level note (no code anchor) */
  anchor: NoteAnchorSchema.optional(),
  title: z.string(),
  /** Markdown body */
  body: z.string(),
  /** AI Q&A note: original question / answer */
  question: z.string().optional(),
  answer: z.string().optional(),
  tags: z.array(z.string()).default([]),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type CodeNote = z.infer<typeof CodeNoteSchema>;

export const NoteCreateInputSchema = z.object({
  anchor: NoteAnchorSchema.optional(),
  title: z.string().min(1),
  body: z.string().default(""),
  tags: z.array(z.string()).default([]),
  question: z.string().optional(),
  answer: z.string().optional(),
});
export type NoteCreateInput = z.infer<typeof NoteCreateInputSchema>;

export const NoteUpdateInputSchema = z.object({
  /** null removes the anchor (converts to a project-level note) */
  anchor: NoteAnchorSchema.nullable().optional(),
  title: z.string().min(1).optional(),
  body: z.string().optional(),
  tags: z.array(z.string()).optional(),
  question: z.string().nullable().optional(),
  answer: z.string().nullable().optional(),
});
export type NoteUpdateInput = z.infer<typeof NoteUpdateInputSchema>;

export interface NotesApi {
  list(path?: string): Promise<CodeNote[]>;
  get(id: string): Promise<CodeNote | null>;
  create(input: NoteCreateInput): Promise<CodeNote>;
  update(id: string, patch: NoteUpdateInput): Promise<CodeNote>;
  remove(id: string): Promise<void>;
  onChanged(cb: () => void): () => void;
}

// ---------------------------------------------------------------- Index (M2)

export interface IndexStats {
  files: number;
  symbols: number;
  chunks: number;
  /** Number of chunks written to vectors */
  vectors?: number;
  building: boolean;
  buildingVectors?: boolean;
}

export interface IndexProgressEvent {
  done: number;
  total: number;
  current: string;
  skipped: number;
  phase?: "lexical" | "vector";
  error?: string;
  /** Indexing target: empty = project index, "dep:<name>" = a dependency source. */
  source?: string;
}

export interface IndexApi {
  status(): Promise<IndexStats>;
  onProgress(cb: (p: IndexProgressEvent) => void): () => void;
}

// ---------------------------------------------------------------- LSP（M2）

export interface HoverInfo {
  /** Concatenated markdown / plaintext content */
  contents: string;
  range?: Range;
}

export interface LocationRef {
  path: string;
  range: Range;
}

/** LSP diagnostics (severity: 1 error / 2 warning / 3 info / 4 hint) */
export interface DiagnosticInfo {
  path: string;
  range: Range;
  severity: number;
  message: string;
  source?: string;
  code?: string;
}

export interface LspApi {
  hover(relPath: string, position: Position): Promise<HoverInfo | null>;
  definition(relPath: string, position: Position): Promise<LocationRef[]>;
  /** Interface/abstract declarations → concrete implementations (empty when unsupported) */
  implementation(relPath: string, position: Position): Promise<LocationRef[]>;
  references(relPath: string, position: Position): Promise<LocationRef[]>;
  /** Fetch diagnostics for a file (refreshed by events after subscribing to onDiagnostics) */
  diagnostics(relPath: string): Promise<DiagnosticInfo[]>;
  /** Diagnostics for all open files (used by the problems panel) */
  allDiagnostics(): Promise<DiagnosticInfo[]>;
  onDiagnostics(cb: (path: string) => void): () => void;
}

// ---------------------------------------------------------------- Ask scope

export const AskScopeSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("project"), workspaceId: z.string() }),
  z.object({ type: z.literal("file"), path: z.string() }),
  z.object({
    type: z.literal("class"),
    path: z.string(),
    symbolId: z.string(),
    /**
     * Precise range/signature from renderer tree-sitter (Go-side symbols are
     * heuristic; prefer this).
     */
    range: RangeSchema.optional(),
    signature: z.string().optional(),
    name: z.string().optional(),
  }),
  z.object({
    type: z.literal("function"),
    path: z.string(),
    symbolId: z.string(),
    range: RangeSchema.optional(),
    signature: z.string().optional(),
    name: z.string().optional(),
  }),
  z.object({ type: z.literal("block"), path: z.string(), range: RangeSchema }),
]);
export type AskScope = z.infer<typeof AskScopeSchema>;

// ---------------------------------------------------------------- Sessions / chat

export const ChatRoleSchema = z.enum(["user", "assistant"]);
export type ChatRole = z.infer<typeof ChatRoleSchema>;

/** Stream events visible to the renderer (translated from Pi session events) */
export type ChatStreamEvent =
  | { kind: "text_delta"; sessionId: string; delta: string }
  /** Model thinking/reasoning delta (Anthropic thinking, OpenAI reasoning) */
  | { kind: "thinking_delta"; sessionId: string; delta: string }
  | { kind: "tool_start"; sessionId: string; toolName: string }
  | { kind: "tool_end"; sessionId: string; toolName: string; ok: boolean }
  | { kind: "settled"; sessionId: string; aborted: boolean }
  | { kind: "error"; sessionId: string; message: string };

export const AskRequestSchema = z.object({
  sessionId: z.string().optional(),
  scope: AskScopeSchema,
  question: z.string().min(1),
});
export type AskRequest = z.infer<typeof AskRequestSchema>;

export interface AskResult {
  sessionId: string;
  /** Disposition after the pi prompt is accepted */
  disposition: string;
}

export interface SessionMeta {
  id: string;
  title: string;
  createdAt: number;
}

export interface StoredMessage {
  id: string;
  role: string;
  content: string;
  scopeJson: string | null;
  createdAt: number;
}

// ---------------------------------------------------------------- Full session replay (M4)

export interface ReplayToolCall {
  id: string;
  name: string;
  /** JSON string (truncated and annotated if too long) */
  arguments?: string;
}

export interface ReplayMessage {
  id: string;
  role: "user" | "assistant" | "toolResult" | "system";
  content: string;
  /** Model thinking content (if any) */
  thinking?: string;
  toolCalls?: ReplayToolCall[];
  toolName?: string;
  isError?: boolean;
  model?: string;
  /** Ask scope JSON captured when the user asked; restores the selected code anchor */
  scopeJson?: string | null;
  timestamp: number;
}

/**
 * Full replay of the pi session JSONL (source of truth for messages); falls back to the
 * ChatStore index when missing.
 */
export interface SessionReplay {
  sessionId: string;
  title: string;
  piSessionId?: string;
  createdAt?: number;
  messages: ReplayMessage[];
  /** Cumulative session usage (sum of pi message usage) */
  usage?: { input: number; output: number; total: number; cost: number };
  /** true = fallback from the ChatStore index (not a full JSONL replay) */
  fromIndex?: boolean;
}

// ---------------------------------------------------------------- IPC contract

export interface WorkspaceApi {
  /** Pops up a system directory picker when dir is empty */
  open(dir?: string): Promise<{ rootPath: string; name: string }>;
  /** Git repository info for the opened project (null when not a git work tree). */
  gitInfo(): Promise<GitRepoInfo | null>;
  getTree(relPath: string, depth?: number): Promise<FileNode[]>;
  readFile(relPath: string): Promise<TextDocument>;
  /** Non-ignored files and directories relative to the root, directories suffixed with "/". */
  listPaths(limit: number): Promise<string[]>;
  /** Literal keyword search under dir (project root when dir is empty). */
  searchText(
    dir: string,
    query: string,
    caseSensitive: boolean,
    maxResults: number,
  ): Promise<TextSearchResult>;
  /** Batched file-system changes under the active project root. */
  onChanged(cb: (batch: WorkspaceChanges) => void): () => void;
}

/** One project's saved reading session: tabs in open order, active tab and scroll offsets. */
export interface ReadingProjectState {
  openFiles: string[];
  activeFile: string;
  scrollTop: Record<string, number>;
  updatedAt?: number;
}

export interface ReadingApi {
  /** Project to reopen on launch; empty when nothing has been saved yet. */
  lastProject(): Promise<string>;
  state(rootPath: string): Promise<ReadingProjectState>;
  save(rootPath: string, state: ReadingProjectState): Promise<void>;
}

export interface OutlineApi {
  getSymbols(relPath: string): Promise<SymbolNode[]>;
  symbolAt(relPath: string, position: Position): Promise<SymbolNode | null>;
}

export interface ChatApi {
  ask(req: AskRequest): Promise<AskResult>;
  steer(sessionId: string, message: string): Promise<"queued" | "handled">;
  abort(sessionId: string): Promise<void>;
  listSessions(): Promise<SessionMeta[]>;
  /** Delete a session and its transcript from the current project. */
  deleteSession(sessionId: string): Promise<void>;
  listMessages(sessionId: string): Promise<StoredMessage[]>;
  /** Full pi JSONL replay (including tool calls/thinking/compaction summary) */
  replay(sessionId: string): Promise<SessionReplay>;
  saveAssistant(sessionId: string, content: string): Promise<void>;
  onEvent(cb: (e: ChatStreamEvent) => void): () => void;
}

/** Whitelisted API exposed by preload to the renderer */
export interface GuanzhaoAPI {
  workspace: WorkspaceApi;
  reading: ReadingApi;
  outline: OutlineApi;
  chat: ChatApi;
  lsp: LspApi;
  index: IndexApi;
  terminal: TerminalApi;
  settings: SettingsApi;
  notes: NotesApi;
}
