import { useEffect, useState } from "react";
import { ChatPanel } from "./components/ChatPanel";
import { CodeView } from "./components/CodeView";
import { FileTree } from "./components/FileTree";
import { NoteEditor } from "./components/NoteEditor";
import { RightPanel } from "./components/RightPanel";
import { SettingsPane } from "./components/SettingsPane";
import { useApp } from "./stores";

export default function App() {
  const rootPath = useApp((s) => s.rootPath);
  const openWorkspace = useApp((s) => s.openWorkspace);
  const handleStreamEvent = useApp((s) => s.handleStreamEvent);
  const handleIndexProgress = useApp((s) => s.handleIndexProgress);
  const handleDiagnosticsEvent = useApp((s) => s.handleDiagnosticsEvent);
  const refreshNotes = useApp((s) => s.refreshNotes);
  const indexProgress = useApp((s) => s.indexProgress);
  const indexDone = useApp((s) => s.indexDone);
  const lastError = useApp((s) => s.lastError);
  const [settingsOpen, setSettingsOpen] = useState(false);

  useEffect(() => {
    const unsubs = [
      window.guanzhao.chat.onEvent(handleStreamEvent),
      window.guanzhao.index.onProgress(handleIndexProgress),
      window.guanzhao.lsp.onDiagnostics(handleDiagnosticsEvent),
      window.guanzhao.notes.onChanged(() => void refreshNotes()),
    ];
    return () => unsubs.forEach((u) => u());
  }, [handleStreamEvent, handleIndexProgress, handleDiagnosticsEvent, refreshNotes]);

  const vectorPhase = indexProgress?.phase === "vector";
  const vectorBusy =
    vectorPhase && (indexProgress?.total ?? 0) > 0 && (indexProgress?.done ?? 0) < (indexProgress?.total ?? 0);
  const indexLabel = vectorPhase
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
  const indexTitle = vectorPhase
    ? indexProgress?.error ?? `向量索引：${indexProgress?.current || "完成"}`
    : indexProgress && !indexDone
      ? `正在索引 ${indexProgress.current}`
      : "索引就绪（项目级提问/检索可用）";

  return (
    <div className="app">
      <header className="topbar">
        <span className="brand">观照</span>
        <span className="subtitle">代码辅助阅读</span>
        <span className="spacer" />
        {rootPath && (
          <span className="index-status" title={indexTitle}>
            {indexLabel}
          </span>
        )}
        {rootPath ? (
          <span className="root-path" title={rootPath}>
            {rootPath}
          </span>
        ) : (
          <button className="primary" onClick={() => void openWorkspace()}>
            打开项目目录
          </button>
        )}
        <button className="ghost" onClick={() => setSettingsOpen(true)}>
          设置
        </button>
      </header>
      {settingsOpen && <SettingsPane onClose={() => setSettingsOpen(false)} />}
      {lastError && <div className="error-bar">⚠️ {lastError}</div>}
      <div className="layout">
        <aside className="sidebar">
          <FileTree />
        </aside>
        <main className="editor-area">
          <CodeView />
        </main>
        <aside className="outline">
          <RightPanel />
        </aside>
        <aside className="chat">
          <ChatPanel />
        </aside>
      </div>
      <NoteEditor />
    </div>
  );
}
