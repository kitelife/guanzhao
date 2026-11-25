/**
 * IPC channel 常量（零运行时依赖）。
 *
 * preload 在 `sandbox: true` 下运行，不能加载 zod 等任意 node_modules，
 * 因此 channel 常量独立成子路径 `@guanzhao/protocol/ipc`，与含 zod schema 的
 * 主入口 `@guanzhao/protocol` 分离。新增 channel 只改这里。
 */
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

export type IpcChannel = (typeof IPC)[keyof typeof IPC];
