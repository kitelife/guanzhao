import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { ChatColumn } from "./components/chat/ChatColumn";
import { CodeView } from "./components/code/CodeView";
import { NoteEditor } from "./components/notes/NoteEditor";
import { RightPanel } from "./components/layout/RightPanel";
import { NoticeBell, NoticeToasts } from "./components/layout/NoticeCenter";
import { ProjectTabs } from "./components/layout/ProjectTabs";
import { SearchResultsPanel } from "./components/search/SearchResultsPanel";
import { SettingsPane } from "./components/settings/SettingsPane";
import { DepsTrustDialog } from "./components/deps/DepsTrustDialog";
import { TerminalDock } from "./components/terminal/TerminalDock";
import { appEvents } from "./api/bridge";
import { isCancellationReason, isCancellationText } from "./lib/errors";
import { matchesShortcut } from "./lib/shortcuts";
import { useApp } from "./stores/app";

const CHAT_WIDTH_KEY = "guanzhao.chatWidthPct";
const DEFAULT_CHAT_WIDTH_PCT = 20;
const MIN_CHAT_WIDTH_PCT = 10;
const MAX_CHAT_WIDTH_PCT = 70;

const SIDEBAR_WIDTH_KEY = "guanzhao.sidebarWidthPx";
const DEFAULT_SIDEBAR_WIDTH = 240;
const MIN_SIDEBAR_WIDTH = 160;
const MAX_SIDEBAR_WIDTH = 720;

function clampChatWidthPct(value: number): number {
  return Math.min(MAX_CHAT_WIDTH_PCT, Math.max(MIN_CHAT_WIDTH_PCT, value));
}

function initialChatWidthPct(): number {
  try {
    const saved = Number(localStorage.getItem(CHAT_WIDTH_KEY));
    return Number.isFinite(saved) && saved > 0
      ? clampChatWidthPct(saved)
      : DEFAULT_CHAT_WIDTH_PCT;
  } catch {
    return DEFAULT_CHAT_WIDTH_PCT;
  }
}

function clampSidebarWidth(value: number, layoutWidth?: number): number {
  const upper =
    layoutWidth && layoutWidth > 0
      ? Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, layoutWidth * 0.6))
      : MAX_SIDEBAR_WIDTH;
  return Math.min(upper, Math.max(MIN_SIDEBAR_WIDTH, value));
}

function initialSidebarWidth(): number {
  try {
    const saved = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY));
    return Number.isFinite(saved) && saved > 0
      ? clampSidebarWidth(saved)
      : DEFAULT_SIDEBAR_WIDTH;
  } catch {
    return DEFAULT_SIDEBAR_WIDTH;
  }
}

export default function App() {
  const rootPath = useApp((s) => s.rootPath);
  const openWorkspace = useApp((s) => s.openWorkspace);
  const handleStreamEvent = useApp((s) => s.handleStreamEvent);
  const handleIndexProgress = useApp((s) => s.handleIndexProgress);
  const handleDiagnosticsEvent = useApp((s) => s.handleDiagnosticsEvent);
  const handleWorkspaceChange = useApp((s) => s.handleWorkspaceChange);
  const refreshOpenDocs = useApp((s) => s.refreshOpenDocs);
  const refreshGitInfo = useApp((s) => s.refreshGitInfo);
  const gitInfo = useApp((s) => s.gitInfo);
  const refreshNotes = useApp((s) => s.refreshNotes);
  const indexProgress = useApp((s) => s.indexProgress);
  const indexDone = useApp((s) => s.indexDone);
  const syncTheme = useApp((s) => s.syncTheme);
  const syncFonts = useApp((s) => s.syncFonts);
  const restoreReading = useApp((s) => s.restoreReading);
  const flushReading = useApp((s) => s.flushReading);
  const terminalOpen = useApp((s) => s.terminal.open);
  const toggleTerminal = useApp((s) => s.toggleTerminal);
  const syncTerminal = useApp((s) => s.syncTerminal);
  const syncTerminalConfig = useApp((s) => s.syncTerminalConfig);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsButtonRef = useRef<HTMLButtonElement>(null);
  const [chatWidthPct, setChatWidthPct] = useState(initialChatWidthPct);
  const [sidebarWidth, setSidebarWidth] = useState(initialSidebarWidth);
  const layoutRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const state = useApp.getState();
      const { shortcuts } = state;
      if (matchesShortcut(event, shortcuts.openSettings)) {
        event.preventDefault();
        setSettingsOpen(true);
        return;
      }
      if (matchesShortcut(event, shortcuts.closeAllTabs)) {
        if (state.openDocs.length === 0) return;
        event.preventDefault();
        void state.closeAllDocs();
        return;
      }
      if (matchesShortcut(event, shortcuts.closeTab)) {
        const path = state.currentDoc?.path;
        if (!path) return;
        event.preventDefault();
        void state.closeDoc(path);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    void syncTheme();
    void syncFonts();
    void restoreReading();
    void syncTerminal();
    void syncTerminalConfig();
  }, [syncTheme, syncFonts, restoreReading, syncTerminal, syncTerminalConfig]);

  useEffect(() => {
    const flush = () => {
      void flushReading();
    };
    window.addEventListener("pagehide", flush);
    window.addEventListener("beforeunload", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("beforeunload", flush);
    };
  }, [flushReading]);

  useEffect(() => {
    try {
      localStorage.setItem(CHAT_WIDTH_KEY, String(chatWidthPct));
    } catch {
      /* Ignore when writes are unavailable (e.g. private mode) */
    }
  }, [chatWidthPct]);

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_WIDTH_KEY, String(Math.round(sidebarWidth)));
    } catch {
      /* Ignore when writes are unavailable (e.g. private mode) */
    }
  }, [sidebarWidth]);

  const startChatResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const layout = layoutRef.current;
    if (!layout) return;
    event.preventDefault();
    const rect = layout.getBoundingClientRect();

    const onMove = (e: PointerEvent) => {
      const pct = ((rect.right - e.clientX) / rect.width) * 100;
      setChatWidthPct(clampChatWidthPct(pct));
    };
    const finish = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      document.body.classList.remove("resizing-chat");
    };

    document.body.classList.add("resizing-chat");
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  };

  const startSidebarResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const layout = layoutRef.current;
    if (!layout) return;
    event.preventDefault();
    const layoutWidth = layout.getBoundingClientRect().width;
    const startX = event.clientX;
    const startWidth = sidebarWidth;

    const onMove = (e: PointerEvent) => {
      const next = startWidth + (e.clientX - startX);
      setSidebarWidth(clampSidebarWidth(next, layoutWidth));
    };
    const finish = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      document.body.classList.remove("resizing-sidebar");
    };

    document.body.classList.add("resizing-sidebar");
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  };

  // Capture render-time errors and surface them. Cancellation is normal control flow
  // (Monaco cancels pending work when switching models, requests go stale, etc.) and
  // must not be reported as an app failure.
  useEffect(() => {
    const report = useApp.getState().reportNotice;
    const onError = (event: ErrorEvent) => {
      if (isCancellationText(event.message)) {
        event.preventDefault();
        return;
      }
      report(`渲染错误：${event.message}`);
    };
    const onRejection = (event: PromiseRejectionEvent) => {
      if (isCancellationReason(event.reason)) {
        event.preventDefault();
        return;
      }
      const reason = event.reason;
      report(`未处理的异步错误：${reason instanceof Error ? reason.message : String(reason)}`);
    };
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, []);

  useEffect(() => {
    const unsubs = [
      appEvents.openProject(() => void openWorkspace()),
      window.guanzhao.chat.onEvent(handleStreamEvent),
      window.guanzhao.index.onProgress(handleIndexProgress),
      window.guanzhao.lsp.onDiagnostics(handleDiagnosticsEvent),
      window.guanzhao.workspace.onChanged(handleWorkspaceChange),
      window.guanzhao.notes.onChanged(() => void refreshNotes()),
      window.guanzhao.terminal.onChanged((status) => useApp.getState().setTerminalStatus(status)),
    ];
    return () => unsubs.forEach((u) => u());
  }, [
    handleStreamEvent,
    handleIndexProgress,
    handleDiagnosticsEvent,
    handleWorkspaceChange,
    refreshNotes,
    openWorkspace,
  ]);

  // Safety net for platforms/watch limits where an event can be missed: re-read the
  // open tabs when the window regains focus. Git state is pull-based by design
  // (the watcher ignores .git): refresh it here to pick up branch switches made
  // in the integrated terminal.
  useEffect(() => {
    const onFocus = () => {
      if (document.hidden) return;
      refreshOpenDocs();
      void refreshGitInfo();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refreshOpenDocs, refreshGitInfo]);

  const vectorPhase = indexProgress?.phase === "vector";
  const depSource = indexProgress?.source?.startsWith("dep:") ? indexProgress.source.slice(4) : "";
  const depPhase = depSource !== "" && !vectorPhase;
  const vectorBusy =
    vectorPhase && (indexProgress?.total ?? 0) > 0 && (indexProgress?.done ?? 0) < (indexProgress?.total ?? 0);
  const depBusy = (indexProgress?.total ?? 0) > 0 && (indexProgress?.done ?? 0) < (indexProgress?.total ?? 0);
  const indexLabel = depPhase
    ? depBusy
      ? `依赖索引 ${depSource} ${indexProgress?.done ?? 0}/${indexProgress?.total ?? 0}`
      : "依赖索引就绪"
    : vectorPhase
      ? vectorBusy
        ? `向量索引 ${indexProgress?.done ?? 0}/${indexProgress?.total ?? 0}`
        : indexProgress?.error
          ? "向量索引失败"
          : "向量索引就绪"
      : indexProgress && !indexDone
        ? `索引中 ${indexProgress.done}/${indexProgress.total}`
        : indexDone
          ? "索引就绪"
          : "未索引";
  const indexTitle = depPhase
    ? `依赖索引 ${depSource}：${indexProgress?.current || "完成"}`
    : vectorPhase
      ? indexProgress?.error ?? `向量索引：${indexProgress?.current || "完成"}`
      : indexProgress && !indexDone
        ? `正在索引 ${indexProgress.current}`
        : "索引就绪（项目级提问/检索可用）";

  const gitLabel = gitInfo
    ? gitInfo.detached
      ? `HEAD 游离 @ ${gitInfo.commitHash ?? ""}`
      : `${gitInfo.branch ?? ""} @ ${gitInfo.commitHash ?? ""}`
    : "";
  const gitDirty = gitInfo?.dirty === true;
  const gitTitleLines = (() => {
    if (!gitInfo) return "";
    const lines: string[] = [];
    lines.push(gitInfo.detached ? `HEAD 游离于 ${gitInfo.commitHash ?? ""}` : `分支：${gitInfo.branch ?? ""}`);
    if (gitInfo.commitTitle) lines.push(`HEAD 提交：${gitInfo.commitTitle}`);
    if (gitInfo.remoteUrl) lines.push(`远程：${gitInfo.remoteUrl}`);
    if (gitInfo.dirty !== undefined) {
      lines.push(gitInfo.dirty ? `⚠️ 有 ${gitInfo.dirtyFiles ?? 0} 项未提交改动` : "工作区干净");
    }
    if (gitInfo.recentCommits?.length) {
      lines.push("最近提交：");
      for (const commit of gitInfo.recentCommits) lines.push(`  ${commit.hash} ${commit.title}`);
    }
    return lines.join("\n");
  })();

  return (
    <div className="app">
      <header className="topbar">
        <span className="brand">观照</span>
        <span className="subtitle">代码辅助阅读</span>
        <ProjectTabs />
        {rootPath && gitInfo && (
          <span className="git-status" title={gitTitleLines}>
            <span className="git-label">{gitLabel}</span>
            {gitDirty && <span className="git-dirty-dot" aria-hidden="true" />}
          </span>
        )}
        {rootPath && (
          <span className="index-status" title={indexTitle}>
            {indexLabel}
          </span>
        )}
        <button
          className={terminalOpen ? "ghost icon-button active" : "ghost icon-button"}
          title={terminalOpen ? "收起终端" : "打开终端"}
          aria-label={terminalOpen ? "收起终端" : "打开终端"}
          aria-pressed={terminalOpen}
          disabled={!rootPath}
          onClick={() => void toggleTerminal()}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
            <path d="M7.5 9.5l3 2.5-3 2.5M12.5 14.5h4" />
          </svg>
        </button>
        <NoticeBell />
        <button
          ref={settingsButtonRef}
          className="ghost icon-button"
          title="设置"
          aria-label="设置"
          onClick={() => setSettingsOpen(true)}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <path d="M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z" />
            <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09A1.7 1.7 0 0 0 9 19.4a1.7 1.7 0 0 0-1.88.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.34-1.88l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.09A1.7 1.7 0 0 0 15 4.6a1.7 1.7 0 0 0 1.88-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 9c.14.37.4.68.74.88" />
          </svg>
        </button>
      </header>
      {settingsOpen && (
        <SettingsPane onClose={() => setSettingsOpen(false)} returnFocus={settingsButtonRef} />
      )}
      <DepsTrustDialog />
      <div className="layout" ref={layoutRef}>
        <div className="workbench">
          <div className="workbench-main">
            <aside className="sidebar" style={{ width: sidebarWidth }}>
              <RightPanel />
            </aside>
            <div
              className="sidebar-resizer"
              role="separator"
              aria-orientation="vertical"
              aria-label="调整文件树列宽度"
              aria-valuenow={Math.round(sidebarWidth)}
              aria-valuemin={MIN_SIDEBAR_WIDTH}
              aria-valuemax={MAX_SIDEBAR_WIDTH}
              title="拖动调整宽度"
              onPointerDown={startSidebarResize}
            />
            <main className="editor-area">
              <CodeView />
            </main>
          </div>
          <SearchResultsPanel />
          <TerminalDock />
        </div>
        <div
          className="chat-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="调整提问与笔记列宽度"
          title="拖动调整宽度"
          onPointerDown={startChatResize}
        />
        <aside className="chat" style={{ width: `${chatWidthPct}%` }}>
          <ChatColumn />
        </aside>
      </div>
      <NoteEditor />
      <NoticeToasts />
    </div>
  );
}
