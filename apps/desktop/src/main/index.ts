/**
 * Electron 主进程入口 —— 窗口与服务装配（设计文档 4.1 进程模型）。
 */
import { app, BrowserWindow, shell } from "electron";
import path from "node:path";
import { ChatService } from "./chat";
import { ChatStore } from "./chat-store";
import { ContextBuilder } from "./context-builder";
import { IndexRuntime } from "./indexing";
import { registerIpc } from "./ipc";
import { LspManager } from "./lsp/manager";
import { NotesStore } from "./notes-store";
import { PiBridge } from "./pi-bridge";
import { PreferencesStore } from "./preferences";
import { writePromptSpec } from "./prompt-spec";
import { WorkspaceService } from "./workspace";
import { IPC } from "@guanzhao/protocol";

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
  const userData = app.getPath("userData");
  const workspace = new WorkspaceService();
  const notes = new NotesStore();
  const preferences = new PreferencesStore(userData);
  const contextBuilder = new ContextBuilder(workspace, notes, preferences);
  const indexing = new IndexRuntime();
  const piBridge = new PiBridge({
    sessionDir: path.join(userData, "pi-sessions"),
    promptSpecPath: writePromptSpec(userData),
  });
  const win = createWindow();
  const lsp = new LspManager({ rootPath: "" });
  const chatStore = new ChatStore(path.join(userData, "guanzhao.db"));
  // 流事件转发由 registerIpc 统一广播到窗口，这里 forward 置空避免重复
  const chat = new ChatService(contextBuilder, piBridge, chatStore, () => {});

  // 打开工作区 → 挂载项目侧笔记 → 后台建索引 → 注入 ContextBuilder / PiBridge MCP 配置
  const onOpened = (rootPath: string) => {
    chat.setWorkspaceId(rootPath);
    notes.attach(rootPath);
    void indexing
      .attach(workspace, userData, (p) => {
        win.webContents.send(IPC.indexProgress, p);
      })
      .then(() => {
        contextBuilder.attachIndex(indexing.index);
        piBridge.configureMcp({
          serverScript: path.join(import.meta.dirname, "../mcp-server.mjs"),
          indexDb: indexing.dbPath,
          workspaceRoot: rootPath,
        });
      });
  };
  registerIpc(workspace, chat, lsp, indexing, notes, contextBuilder, onOpened);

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
