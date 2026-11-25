/**
 * IPC 注册 —— 所有跨进程调用的唯一入口（channel 常量来自 protocol）。
 */
import { BrowserWindow, ipcMain } from "electron";
import { IPC, type AskRequest, type Position } from "@guanzhao/protocol";
import { TreeSitterService } from "@guanzhao/treesitter";
import type { ChatService } from "./chat";
import type { IndexRuntime } from "./indexing";
import type { LspManager } from "./lsp/manager";
import { installLsp, lspServerStatus, piStatus } from "./settings";
import type { WorkspaceService } from "./workspace";

export function registerIpc(
  workspace: WorkspaceService,
  chat: ChatService,
  lsp: LspManager,
  indexing: IndexRuntime,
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
  ipcMain.handle(IPC.chatSaveAssistant, async (_e, sessionId: string, content: string) =>
    chat.saveAssistant(sessionId, content),
  );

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
    if (!index) return { files: 0, symbols: 0, chunks: 0, building: indexing.isBuilding };
    return { ...index.stats(), building: indexing.isBuilding };
  });

  ipcMain.handle(IPC.settingsLspStatus, async () => lspServerStatus(lsp.status().map((s) => s.languageId)));
  ipcMain.handle(IPC.settingsInstallLsp, async (_e, command: string) => installLsp(command));
  ipcMain.handle(IPC.settingsPiStatus, async () => piStatus());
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
