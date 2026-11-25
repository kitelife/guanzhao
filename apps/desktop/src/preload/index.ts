/**
 * preload —— contextBridge 白名单 API（contextIsolation + sandbox 下运行）。
 */
import { contextBridge, ipcRenderer } from "electron";
import {
  IPC,
  type ChatStreamEvent,
  type GuanzhaoAPI,
  type IndexProgressEvent,
} from "@guanzhao/protocol";

const api: GuanzhaoAPI = {
  workspace: {
    open: (dir?: string) => ipcRenderer.invoke(IPC.workspaceOpen, dir),
    getTree: (relPath: string) => ipcRenderer.invoke(IPC.workspaceTree, relPath),
    readFile: (relPath: string) => ipcRenderer.invoke(IPC.workspaceReadFile, relPath),
  },
  outline: {
    getSymbols: (relPath: string) => ipcRenderer.invoke(IPC.outlineSymbols, relPath),
    symbolAt: (relPath: string, position) => ipcRenderer.invoke(IPC.outlineSymbolAt, relPath, position),
  },
  chat: {
    ask: (req) => ipcRenderer.invoke(IPC.chatAsk, req),
    steer: (sessionId: string, message: string) => ipcRenderer.invoke(IPC.chatSteer, sessionId, message),
    abort: (sessionId: string) => ipcRenderer.invoke(IPC.chatAbort, sessionId),
    listSessions: () => ipcRenderer.invoke(IPC.chatListSessions),
    listMessages: (sessionId: string) => ipcRenderer.invoke(IPC.chatListMessages, sessionId),
    saveAssistant: (sessionId: string, content: string) =>
      ipcRenderer.invoke(IPC.chatSaveAssistant, sessionId, content),
    onEvent: (cb: (e: ChatStreamEvent) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, e: ChatStreamEvent) => cb(e);
      ipcRenderer.on(IPC.chatEvent, listener);
      return () => ipcRenderer.removeListener(IPC.chatEvent, listener);
    },
  },
  lsp: {
    hover: (relPath: string, position) => ipcRenderer.invoke(IPC.lspHover, relPath, position),
    definition: (relPath: string, position) => ipcRenderer.invoke(IPC.lspDefinition, relPath, position),
    references: (relPath: string, position) => ipcRenderer.invoke(IPC.lspReferences, relPath, position),
    diagnostics: (relPath: string) => ipcRenderer.invoke(IPC.lspDiagnostics, relPath),
    allDiagnostics: () => ipcRenderer.invoke(IPC.lspAllDiagnostics),
    onDiagnostics: (cb: (path: string) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, p: string) => cb(p);
      ipcRenderer.on(IPC.lspDiagnosticsEvent, listener);
      return () => ipcRenderer.removeListener(IPC.lspDiagnosticsEvent, listener);
    },
  },
  index: {
    status: () => ipcRenderer.invoke(IPC.indexStatus),
    onProgress: (cb: (p: IndexProgressEvent) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, p: IndexProgressEvent) => cb(p);
      ipcRenderer.on(IPC.indexProgress, listener);
      return () => ipcRenderer.removeListener(IPC.indexProgress, listener);
    },
  },
  settings: {
    lspStatus: () => ipcRenderer.invoke(IPC.settingsLspStatus),
    installLsp: (command: string) => ipcRenderer.invoke(IPC.settingsInstallLsp, command),
    piStatus: () => ipcRenderer.invoke(IPC.settingsPiStatus),
    rebuildIndex: () => ipcRenderer.invoke(IPC.settingsRebuildIndex),
  },
};

contextBridge.exposeInMainWorld("guanzhao", api);
