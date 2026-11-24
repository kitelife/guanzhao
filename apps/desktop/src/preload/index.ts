/**
 * preload —— contextBridge 白名单 API（contextIsolation + sandbox 下运行）。
 */
import { contextBridge, ipcRenderer } from "electron";
import { IPC, type ChatStreamEvent, type GuanzhaoAPI } from "@guanzhao/protocol";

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
    onEvent: (cb: (e: ChatStreamEvent) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, e: ChatStreamEvent) => cb(e);
      ipcRenderer.on(IPC.chatEvent, listener);
      return () => ipcRenderer.removeListener(IPC.chatEvent, listener);
    },
  },
};

contextBridge.exposeInMainWorld("guanzhao", api);
