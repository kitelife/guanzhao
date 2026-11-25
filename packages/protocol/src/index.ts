/**
 * 前后端共享的领域类型与 IPC 契约（zod schema + 推断类型）。
 * 所有跨 main/renderer 边界的数据都必须在此声明。
 */
import { z } from "zod";

// ---------------------------------------------------------------- 基础结构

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
  /** 相对项目根的路径，使用 '/' 分隔 */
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
  /** 是否因超大文件被截断 */
  truncated: z.boolean().default(false),
});
export type TextDocument = z.infer<typeof TextDocumentSchema>;

// ---------------------------------------------------------------- 符号（大纲）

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
  /** 单行签名（含修饰符/返回类型） */
  signature: string;
  /** 名称范围 */
  range: Range;
  /** 含 docstring/注释的完整范围 */
  fullRange: Range;
  children: SymbolNode[];
  language: string;
}

// ---------------------------------------------------------------- 设置（M3）

export interface LspServerStatus {
  languageId: string;
  displayName: string;
  command: string;
  found: boolean;
  active: boolean;
  installCmd: string;
  autoInstallable: boolean;
}

export interface PiStatus {
  cliAvailable: boolean;
  mcpConfigured: boolean;
  agentDirExists: boolean;
  configDir: string;
}

/** M4：可插拔上下文提供者（内置注册表，设置页可启停） */
export interface ContextProviderInfo {
  id: string;
  displayName: string;
  description: string;
  enabled: boolean;
}

/** M4：向量检索（OpenAI 兼容 /embeddings 端点） */
export interface EmbeddingConfigView {
  enabled: boolean;
  endpoint: string;
  model: string;
  batchSize: number;
  /** 是否已保存 API Key（不回传明文） */
  apiKeySet: boolean;
  indexedChunks: number;
  totalChunks: number;
  building: boolean;
}

export interface EmbeddingConfigPatch {
  enabled?: boolean;
  endpoint?: string;
  model?: string;
  batchSize?: number;
  /** 空字符串 = 清除；省略 = 保持不变 */
  apiKey?: string | null;
}

export interface EmbeddingTestInput {
  endpoint: string;
  model: string;
  /** 留空时用已保存的 Key */
  apiKey?: string | null;
}

export interface EmbeddingTestResult {
  ok: boolean;
  dimensions?: number;
  message: string;
}

export interface SettingsApi {
  lspStatus(): Promise<LspServerStatus[]>;
  installLsp(command: string): Promise<{ ok: boolean; output: string }>;
  piStatus(): Promise<PiStatus>;
  rebuildIndex(): Promise<void>;
  contextProviders(): Promise<ContextProviderInfo[]>;
  setContextProvider(id: string, enabled: boolean): Promise<ContextProviderInfo[]>;
  embeddingConfig(): Promise<EmbeddingConfigView>;
  saveEmbeddingConfig(patch: EmbeddingConfigPatch): Promise<EmbeddingConfigView>;
  testEmbedding(input?: EmbeddingTestInput): Promise<EmbeddingTestResult>;
  rebuildEmbeddings(): Promise<void>;
}

// ---------------------------------------------------------------- 笔记 / 标注（M4）

export const NoteAnchorSchema = z.object({
  /** 相对工作区根的路径 */
  path: z.string(),
  /** 0-based，含端点 */
  startLine: z.number().int().nonnegative(),
  endLine: z.number().int().nonnegative(),
});
export type NoteAnchor = z.infer<typeof NoteAnchorSchema>;

export const CodeNoteSchema = z.object({
  id: z.string(),
  /** 省略表示项目级笔记（无代码锚点） */
  anchor: NoteAnchorSchema.optional(),
  title: z.string(),
  /** Markdown 正文 */
  body: z.string(),
  /** AI 问答笔记：原始问题 / 回答 */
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
  /** null 表示移除锚点（转为项目级笔记） */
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

// ---------------------------------------------------------------- 索引（M2）

export interface IndexStats {
  files: number;
  symbols: number;
  chunks: number;
  /** 已写入向量的 chunk 数 */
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
}

export interface IndexApi {
  status(): Promise<IndexStats>;
  onProgress(cb: (p: IndexProgressEvent) => void): () => void;
}

// ---------------------------------------------------------------- LSP（M2）

export interface HoverInfo {
  /** markdown / plaintext 拼接内容 */
  contents: string;
  range?: Range;
}

export interface LocationRef {
  path: string;
  range: Range;
}

/** LSP 诊断（severity: 1 error / 2 warning / 3 info / 4 hint） */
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
  references(relPath: string, position: Position): Promise<LocationRef[]>;
  /** 拉取指定文件诊断（订阅 onDiagnostics 后按事件刷新） */
  diagnostics(relPath: string): Promise<DiagnosticInfo[]>;
  /** 全部已打开文件的诊断（问题面板用） */
  allDiagnostics(): Promise<DiagnosticInfo[]>;
  onDiagnostics(cb: (path: string) => void): () => void;
}

// ---------------------------------------------------------------- 提问作用域

export const AskScopeSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("project"), workspaceId: z.string() }),
  z.object({ type: z.literal("file"), path: z.string() }),
  z.object({ type: z.literal("class"), path: z.string(), symbolId: z.string() }),
  z.object({ type: z.literal("function"), path: z.string(), symbolId: z.string() }),
  z.object({ type: z.literal("block"), path: z.string(), range: RangeSchema }),
]);
export type AskScope = z.infer<typeof AskScopeSchema>;

// ---------------------------------------------------------------- 会话 / 对话

export const ChatRoleSchema = z.enum(["user", "assistant"]);
export type ChatRole = z.infer<typeof ChatRoleSchema>;

/** 渲染端可见的流事件（由 Pi 会话事件翻译而来） */
export type ChatStreamEvent =
  | { kind: "text_delta"; sessionId: string; delta: string }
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
  /** pi prompt 接受后的 disposition */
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

// ---------------------------------------------------------------- 会话完整回放（M4）

export interface ReplayToolCall {
  id: string;
  name: string;
  /** JSON 字符串（超长会被截断并标注） */
  arguments?: string;
}

export interface ReplayMessage {
  id: string;
  role: "user" | "assistant" | "toolResult" | "system";
  content: string;
  /** 模型思考内容（若有） */
  thinking?: string;
  toolCalls?: ReplayToolCall[];
  toolName?: string;
  isError?: boolean;
  model?: string;
  timestamp: number;
}

/** pi 会话 JSONL 的完整回放（消息真相源），缺失时 ChatStore 索引兜底 */
export interface SessionReplay {
  sessionId: string;
  title: string;
  piSessionId?: string;
  createdAt?: number;
  messages: ReplayMessage[];
  /** 会话累计用量（pi 消息 usage 求和） */
  usage?: { input: number; output: number; total: number; cost: number };
  /** true = 由 ChatStore 索引兜底（非 JSONL 完整回放） */
  fromIndex?: boolean;
}

// ---------------------------------------------------------------- IPC 契约

export interface WorkspaceApi {
  /** dir 为空时弹出系统目录选择框 */
  open(dir?: string): Promise<{ rootPath: string; name: string }>;
  getTree(relPath: string, depth?: number): Promise<FileNode[]>;
  readFile(relPath: string): Promise<TextDocument>;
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
  listMessages(sessionId: string): Promise<StoredMessage[]>;
  /** pi JSONL 完整回放（含工具调用/思考/压缩摘要） */
  replay(sessionId: string): Promise<SessionReplay>;
  saveAssistant(sessionId: string, content: string): Promise<void>;
  onEvent(cb: (e: ChatStreamEvent) => void): () => void;
}

/** preload 暴露给渲染进程的白名单 API */
export interface GuanzhaoAPI {
  workspace: WorkspaceApi;
  outline: OutlineApi;
  chat: ChatApi;
  lsp: LspApi;
  index: IndexApi;
  settings: SettingsApi;
  notes: NotesApi;
}

export const IPC = {
  workspaceOpen: "workspace:open",
  workspaceTree: "workspace:tree",
  workspaceReadFile: "workspace:readFile",
  outlineSymbols: "outline:symbols",
  outlineSymbolAt: "outline:symbolAt",
  chatAsk: "chat:ask",
  chatSteer: "chat:steer",
  chatAbort: "chat:abort",
  chatListSessions: "chat:listSessions",
  chatListMessages: "chat:listMessages",
  chatReplay: "chat:replay",
  chatSaveAssistant: "chat:saveAssistant",
  chatEvent: "chat:event",
  lspHover: "lsp:hover",
  lspDefinition: "lsp:definition",
  lspReferences: "lsp:references",
  lspDiagnostics: "lsp:diagnostics",
  lspAllDiagnostics: "lsp:allDiagnostics",
  lspDiagnosticsEvent: "lsp:diagnosticsEvent",
  indexStatus: "index:status",
  indexProgress: "index:progress",
  settingsLspStatus: "settings:lspStatus",
  settingsInstallLsp: "settings:installLsp",
  settingsPiStatus: "settings:piStatus",
  settingsRebuildIndex: "settings:rebuildIndex",
  settingsContextProviders: "settings:contextProviders",
  settingsSetContextProvider: "settings:setContextProvider",
  settingsEmbeddingConfig: "settings:embeddingConfig",
  settingsSaveEmbeddingConfig: "settings:saveEmbeddingConfig",
  settingsTestEmbedding: "settings:testEmbedding",
  settingsRebuildEmbeddings: "settings:rebuildEmbeddings",
  notesList: "notes:list",
  notesGet: "notes:get",
  notesCreate: "notes:create",
  notesUpdate: "notes:update",
  notesRemove: "notes:remove",
  notesChanged: "notes:changed",
} as const;
