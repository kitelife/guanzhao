/**
 * Electron 主进程入口 —— 窗口与服务装配（设计文档 4.1 进程模型）。
 */
import { app, BrowserWindow, shell } from "electron";
import path from "node:path";
import { ChatService } from "./chat";
import { ContextBuilder } from "./context-builder";
import { registerIpc } from "./ipc";
import { PiBridge } from "./pi-bridge";
import { WorkspaceService } from "./workspace";

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    title: "观照 · 代码辅助阅读",
    backgroundColor: "#111418",
    webPreferences: {
      preload: path.join(import.meta.dirname, "../preload/index.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  // 外链用系统浏览器打开
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https:") || url.startsWith("http:")) shell.openExternal(url);
    return { action: "deny" };
  });
  return win;
}

app.whenReady().then(() => {
  const workspace = new WorkspaceService();
  const contextBuilder = new ContextBuilder(workspace);
  const piBridge = new PiBridge({
    sessionDir: path.join(app.getPath("userData"), "pi-sessions"),
  });
  const win = createWindow();
  // 流事件转发由 registerIpc 统一广播到窗口，这里 forward 置空避免重复
  const chat = new ChatService(contextBuilder, piBridge, () => {});
  registerIpc(workspace, chat);

  if (process.env.ELECTRON_RENDERER_URL) {
    win.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    win.loadFile(path.join(import.meta.dirname, "../renderer/index.html"));
  }

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
