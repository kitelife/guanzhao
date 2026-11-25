/**
 * IPC 注册 —— 所有跨进程调用的唯一入口（channel 常量来自 protocol）。
 */
import { BrowserWindow, ipcMain } from "electron";
import {
  IPC,
  NoteCreateInputSchema,
  NoteUpdateInputSchema,
  type AskRequest,
  type EmbeddingConfigPatch,
  type EmbeddingConfigView,
  type EmbeddingTestInput,
  type NoteCreateInput,
  type NoteUpdateInput,
  type Position,
} from "@guanzhao/protocol";
import { TreeSitterService } from "@guanzhao/treesitter";
import type { ChatService } from "./chat";
import type { ContextBuilder } from "./context-builder";
import { createEmbedder, testEmbedding } from "./embedding";
import type { IndexRuntime } from "./indexing";
import type { LspManager } from "./lsp/manager";
import type { NotesStore } from "./notes-store";
import type { PreferencesStore } from "./preferences";
import { installLsp, lspServerStatus, piStatus } from "./settings";
import type { WorkspaceService } from "./workspace";

function broadcast(channel: string, ...args: unknown[]): void {
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send(channel, ...args);
  }
}

function embeddingView(
  preferences: PreferencesStore,
  indexing: IndexRuntime,
): EmbeddingConfigView {
  const cfg = preferences.embeddingSettings;
  const stats = indexing.index?.stats();
  return {
    enabled: cfg.enabled,
    endpoint: cfg.endpoint,
    model: cfg.model,
    batchSize: cfg.batchSize,
    apiKeySet: preferences.hasEmbeddingApiKey,
    indexedChunks: stats?.vectors ?? 0,
    totalChunks: stats?.chunks ?? 0,
    building: indexing.isBuildingVectors,
  };
}

export function registerIpc(
  workspace: WorkspaceService,
  chat: ChatService,
  lsp: LspManager,
  indexing: IndexRuntime,
  notes: NotesStore,
  contextBuilder: ContextBuilder,
  preferences: PreferencesStore,
  onOpened: (rootPath: string) => void,
): void {
  ipcMain.handle(IPC.workspaceOpen, async (_e, dir?: string) => {
    const result = await workspace.open(dir);
    await lsp.attachRoot(result.rootPath);
    onOpened(result.rootPath);
    return result;
  });
  ipcMain.handle(IPC.workspaceTree, async (_e, relPath: string) => workspace.getTree(relPath, 1));
  ipcMain.handle(IPC.workspaceReadFile, async (_e, relPath: string) => workspace.readFile(relPath));

  ipcMain.handle(IPC.outlineSymbols, async (_e, relPath: string) => {
    const doc = await workspace.readFile(relPath);
    const version = await workspace.fileVersion(relPath);
    return TreeSitterService.getSymbols(relPath, doc.text, version);
  });

  ipcMain.handle(IPC.outlineSymbolAt, async (_e, relPath: string, position: Position) => {
    const doc = await workspace.readFile(relPath);
    const version = await workspace.fileVersion(relPath);
    return TreeSitterService.symbolAtPosition(relPath, doc.text, version, position);
  });

  ipcMain.handle(IPC.chatAsk, async (_e, req: AskRequest) => chat.ask(req));
  ipcMain.handle(IPC.chatSteer, async (_e, sessionId: string, message: string) =>
    chat.steer(sessionId, message),
  );
  ipcMain.handle(IPC.chatAbort, async (_e, sessionId: string) => chat.abort(sessionId));
  ipcMain.handle(IPC.chatListSessions, async () => chat.listSessions());
  ipcMain.handle(IPC.chatListMessages, async (_e, sessionId: string) => chat.listMessages(sessionId));
  ipcMain.handle(IPC.chatReplay, async (_e, sessionId: string) => chat.replay(sessionId));
  ipcMain.handle(IPC.chatSaveAssistant, async (_e, sessionId: string, content: string) =>
    chat.saveAssistant(sessionId, content),
  );

  // ---------------------------------------------------------------- 笔记
  const notifyNotes = () => broadcast(IPC.notesChanged);
  ipcMain.handle(IPC.notesList, async (_e, relPath?: string) => notes.list(relPath));
  ipcMain.handle(IPC.notesGet, async (_e, id: string) => notes.get(id));
  ipcMain.handle(IPC.notesCreate, async (_e, input: NoteCreateInput) => {
    const note = notes.create(NoteCreateInputSchema.parse(input));
    notifyNotes();
    return note;
  });
  ipcMain.handle(IPC.notesUpdate, async (_e, id: string, patch: NoteUpdateInput) => {
    const note = notes.update(id, NoteUpdateInputSchema.parse(patch));
    notifyNotes();
    return note;
  });
  ipcMain.handle(IPC.notesRemove, async (_e, id: string) => {
    notes.remove(id);
    notifyNotes();
  });

  ipcMain.handle(IPC.lspHover, async (_e, relPath: string, position: Position) => {
    const doc = await workspace.readFile(relPath);
    return lsp.hover(relPath, doc.text, position);
  });
  ipcMain.handle(IPC.lspDefinition, async (_e, relPath: string, position: Position) => {
    const doc = await workspace.readFile(relPath);
    return lsp.definition(relPath, doc.text, position);
  });
  ipcMain.handle(IPC.lspReferences, async (_e, relPath: string, position: Position) => {
    const doc = await workspace.readFile(relPath);
    return lsp.references(relPath, doc.text, position);
  });

  ipcMain.handle(IPC.lspDiagnostics, async (_e, relPath: string) => lsp.getDiagnostics(relPath));
  ipcMain.handle(IPC.lspAllDiagnostics, async () => lsp.allDiagnostics());
  lsp.onDiagnostics((relPath) => {
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send(IPC.lspDiagnosticsEvent, relPath);
    }
  });

  ipcMain.handle(IPC.indexStatus, async () => {
    const index = indexing.index;
    const buildingVectors = indexing.isBuildingVectors;
    if (!index) {
      return { files: 0, symbols: 0, chunks: 0, vectors: 0, building: indexing.isBuilding, buildingVectors };
    }
    return { ...index.stats(), building: indexing.isBuilding, buildingVectors };
  });

  ipcMain.handle(IPC.settingsLspStatus, async () => lspServerStatus(lsp.status().map((s) => s.languageId)));
  ipcMain.handle(IPC.settingsInstallLsp, async (_e, command: string) => installLsp(command));
  ipcMain.handle(IPC.settingsPiStatus, async () => piStatus());
  ipcMain.handle(IPC.settingsContextProviders, async () => contextBuilder.listProviders());
  ipcMain.handle(IPC.settingsSetContextProvider, async (_e, id: string, enabled: boolean) =>
    contextBuilder.setProviderEnabled(id, enabled),
  );

  // ---------------------------------------------------------------- Embedding
  ipcMain.handle(IPC.settingsEmbeddingConfig, async () => embeddingView(preferences, indexing));
  ipcMain.handle(IPC.settingsSaveEmbeddingConfig, async (_e, patch: EmbeddingConfigPatch) => {
    preferences.setEmbeddingConfig(patch);
    if (!preferences.embeddingOptions.enabled || !createEmbedder(preferences.embeddingOptions)) {
      indexing.clearVectors();
    } else {
      void indexing.rebuildVectors((p) => broadcast(IPC.indexProgress, p));
    }
    return embeddingView(preferences, indexing);
  });
  ipcMain.handle(IPC.settingsTestEmbedding, async (_e, input?: EmbeddingTestInput) => {
    const base = preferences.embeddingOptions;
    return testEmbedding({
      ...base,
      ...(input ? { endpoint: input.endpoint, model: input.model } : {}),
      ...(input?.apiKey ? { apiKey: input.apiKey } : {}),
    });
  });
  ipcMain.handle(IPC.settingsRebuildEmbeddings, async () => {
    await indexing.rebuildVectors((p) => broadcast(IPC.indexProgress, p));
  });

  ipcMain.handle(IPC.settingsRebuildIndex, async () => {
    await indexing.rebuild((p) => {
      for (const win of BrowserWindow.getAllWindows()) {
        win.webContents.send(IPC.indexProgress, p);
      }
    });
  });

  // 流事件广播到所有窗口（M1 单窗口）
  chat.onEvent((event) => {
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send(IPC.chatEvent, event);
    }
  });
}
