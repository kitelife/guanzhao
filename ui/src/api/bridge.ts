/**
 * Renderer API adapter: maps the original Electron preload `window.guanzhao` contract
 * onto the mygo-generated typed client (Go service) + the in-browser tree-sitter outline.
 *
 * React components and stores stay unaware of the backend difference and only use
 * `window.guanzhao`.
 */
import type {
  AskRequest,
  ChatStreamEvent,
  DepsTrustRequest,
  EmbeddingConfigPatch,
  EmbeddingTestInput,
  GuanzhaoAPI,
  IndexProgressEvent,
  NoteCreateInput,
  NoteUpdateInput,
  ProviderConfigPatch,
  ProviderTestInput,
  TerminalStatus,
  WorkspaceChanges,
} from "@guanzhao/protocol";
import { Chat, Index, Lsp, Notes, Reading, Settings, Terminal, Workspace, events } from "../mygo";
import type { FileNode } from "@guanzhao/protocol";
import { outlineService } from "../lib/outline";

const api: GuanzhaoAPI = {
  workspace: {
    open: (dir?: string) => Workspace.open(dir ?? ""),
    gitInfo: () => Workspace.gitInfo(),
    getTree: (relPath: string) => Workspace.getTree(relPath) as unknown as Promise<FileNode[]>,
    readFile: (relPath: string) => Workspace.readFile(relPath),
    listPaths: (limit: number) => Workspace.listPaths(limit),
    searchText: (dir, query, caseSensitive, maxResults) =>
      Workspace.searchText(dir, query, caseSensitive, maxResults),
    onChanged: (cb) =>
      events.workspaceChanged.on((batch) => cb(batch as WorkspaceChanges)),
  },
  reading: {
    lastProject: () => Reading.lastProject(),
    state: (rootPath) => Reading.state(rootPath),
    save: (rootPath, state) => Reading.save(rootPath, state),
  },
  outline: {
    getSymbols: (relPath: string) => outlineService.getSymbols(relPath),
    symbolAt: (relPath, position) => outlineService.symbolAt(relPath, position),
  },
  chat: {
    ask: (req: AskRequest) => Chat.ask(req),
    steer: async (sessionId, message) => (await Chat.steer(sessionId, message)) as "queued" | "handled",
    abort: (sessionId) => Chat.abort(sessionId),
    listSessions: () => Chat.listSessions(),
    deleteSession: (sessionId) => Chat.deleteSession(sessionId),
    listMessages: (sessionId) => Chat.listMessages(sessionId),
    replay: (sessionId) =>
      Chat.replay(sessionId) as unknown as Promise<import("@guanzhao/protocol").SessionReplay>,
    saveAssistant: async (sessionId, content) => {
      await Chat.saveAssistant(sessionId, content);
    },
    onEvent: (cb: (event: ChatStreamEvent) => void) =>
      events.chatEvent.on((event) => cb(event as unknown as ChatStreamEvent)),
  },
  lsp: {
    hover: (relPath, position) => Lsp.hover(relPath, position),
    definition: (relPath, position) => Lsp.definition(relPath, position),
    implementation: (relPath, position) => Lsp.implementation(relPath, position),
    references: (relPath, position) => Lsp.references(relPath, position),
    diagnostics: (relPath) => Lsp.diagnostics(relPath),
    allDiagnostics: () => Lsp.allDiagnostics(),
    onDiagnostics: (cb: (path: string) => void) => events.lspDiagnostics.on(cb),
  },
  index: {
    status: () => Index.status(),
    onProgress: (cb: (progress: IndexProgressEvent) => void) =>
      events.indexProgress.on((progress) => cb(progress as unknown as IndexProgressEvent)),
  },
  terminal: {
    status: () => Terminal.status(),
    toggle: () => Terminal.toggle(),
    close: () => Terminal.close(),
    restart: () => Terminal.restart(),
    dispose: (rootPath) => Terminal.dispose(rootPath),
    read: (rootPath) => Terminal.read(rootPath),
    send: (rootPath, data) => Terminal.send(rootPath, data),
    resize: (rootPath, cols, rows) => Terminal.resize(rootPath, cols, rows),
    reset: (rootPath) => Terminal.reset(rootPath),
    setPanelHeight: (height) => Terminal.setPanelHeight(height),
    onChanged: (cb) => events.terminalChanged.on((status) => cb(status as TerminalStatus)),
  },
  settings: {
    theme: () => Settings.theme(),
    setTheme: (theme) => Settings.setTheme(theme),
    fonts: () => Settings.fonts(),
    saveFonts: (patch) => Settings.setFonts(patch),
    maxToolRounds: () => Settings.maxToolRounds(),
    saveMaxToolRounds: (rounds) => Settings.setMaxToolRounds(rounds),
    lspStatus: () => Settings.lspStatus(),
    pathEnv: () => Settings.pathEnv(),
    installLsp: (command) => Settings.installLsp(command),
    providerConfig: () => Settings.providerConfig(),
    saveProviderConfig: (patch: ProviderConfigPatch) => {
      const { apiKey, ...rest } = patch;
      return Settings.saveProviderConfig({
        ...rest,
        ...(apiKey === null ? { clearApiKey: true } : apiKey !== undefined ? { apiKey } : {}),
      } as never);
    },
    testProvider: (input: ProviderTestInput) =>
      Settings.testProvider({
        kind: input.kind,
        endpoint: input.endpoint,
        model: input.model,
        apiKey: input.apiKey ?? "",
      }),
    rebuildIndex: () => Settings.rebuildIndex(),
    contextProviders: () => Settings.contextProviders(),
    setContextProvider: (id, enabled) => Settings.setContextProvider(id, enabled),
    embeddingConfig: () => Settings.embeddingConfig(),
    saveEmbeddingConfig: (patch: EmbeddingConfigPatch) => {
      const { apiKey, ...rest } = patch;
      return Settings.saveEmbeddingConfig({
        ...rest,
        ...(apiKey === null ? { clearApiKey: true } : apiKey !== undefined ? { apiKey } : {}),
      } as never);
    },
    testEmbedding: (input?: EmbeddingTestInput) =>
      Settings.testEmbedding({
        endpoint: input?.endpoint ?? "",
        model: input?.model ?? "",
        apiKey: input?.apiKey ?? "",
      }),
    rebuildEmbeddings: () => Settings.rebuildEmbeddings(),
    terminalConfig: () => Settings.terminalConfig(),
    saveTerminalConfig: (patch) => Settings.saveTerminalConfig(patch),
    dependencies: () => Settings.dependencies(),
    saveDependencies: (list) => Settings.saveDependencies(list),
    projectDeps: () => Settings.projectDeps(),
    saveProjectDeps: (list) => Settings.saveProjectDeps(list),
    trustProjectDeps: (rootPath, trusted) => Settings.trustProjectDeps(rootPath, trusted),
    depIndexStats: () => Settings.depIndexStats(),
    rebuildDepIndex: (name) => Settings.rebuildDepIndex(name),
  },
  notes: {
    list: (path?: string) => Notes.list(path ?? ""),
    get: (id) => Notes.get(id),
    create: (input: NoteCreateInput) => Notes.create(input),
    update: (id, patch: NoteUpdateInput) => Notes.update(id, patch as never),
    remove: (id) => Notes.remove(id),
    onChanged: (cb: () => void) => events.notesChanged.on(cb),
  },
};

/** App-level events (outside the window.guanzhao contract): menu request to open a project. */
export const appEvents = {
  openProject: (cb: () => void) => events.projectOpen.on(() => cb()),
};

/** Dependency-source events: request to confirm a project's .guanzhao/deps.json. */
export const depsEvents = {
  onTrustRequest: (cb: (req: DepsTrustRequest) => void) =>
    events.depsTrust.on((req) => cb(req as unknown as DepsTrustRequest)),
};

export function installBridge(): void {
  window.guanzhao = api;
}
