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

export interface SettingsApi {
  lspStatus(): Promise<LspServerStatus[]>;
  installLsp(command: string): Promise<{ ok: boolean; output: string }>;
  piStatus(): Promise<PiStatus>;
  rebuildIndex(): Promise<void>;
}

// ---------------------------------------------------------------- 索引（M2）

export interface IndexStats {
  files: number;
  symbols: number;
  chunks: number;
  building: boolean;
}

export interface IndexProgressEvent {
  done: number;
  total: number;
  current: string;
  skipped: number;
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
} as const;
