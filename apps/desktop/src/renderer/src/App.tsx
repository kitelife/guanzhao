import { useEffect } from "react";
import { ChatPanel } from "./components/ChatPanel";
import { CodeView } from "./components/CodeView";
import { FileTree } from "./components/FileTree";
import { OutlinePanel } from "./components/OutlinePanel";
import { useApp } from "./stores";

export default function App() {
  const rootPath = useApp((s) => s.rootPath);
  const openWorkspace = useApp((s) => s.openWorkspace);
  const handleStreamEvent = useApp((s) => s.handleStreamEvent);
  const handleIndexProgress = useApp((s) => s.handleIndexProgress);
  const indexProgress = useApp((s) => s.indexProgress);
  const indexDone = useApp((s) => s.indexDone);
  const lastError = useApp((s) => s.lastError);

  useEffect(() => {
    const unsubs = [
      window.guanzhao.chat.onEvent(handleStreamEvent),
      window.guanzhao.index.onProgress(handleIndexProgress),
    ];
    return () => unsubs.forEach((u) => u());
  }, [handleStreamEvent, handleIndexProgress]);

  return (
    <div className="app">
      <header className="topbar">
        <span className="brand">观照</span>
        <span className="subtitle">代码辅助阅读</span>
        <span className="spacer" />
        {rootPath && (
          <span
            className="index-status"
            title={
              indexProgress && !indexDone
                ? `正在索引 ${indexProgress.current}`
                : "索引就绪（项目级提问/检索可用）"
            }
          >
            {indexProgress && !indexDone
              ? `索引中 ${indexProgress.done}/${indexProgress.total}`
              : indexDone
                ? "索引就绪"
                : "未索引"}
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
      </header>
      {lastError && <div className="error-bar">⚠️ {lastError}</div>}
      <div className="layout">
        <aside className="sidebar">
          <FileTree />
        </aside>
        <main className="editor-area">
          <CodeView />
        </main>
        <aside className="outline">
          <OutlinePanel />
        </aside>
        <aside className="chat">
          <ChatPanel />
        </aside>
      </div>
    </div>
  );
}
