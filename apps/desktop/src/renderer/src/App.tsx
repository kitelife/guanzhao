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
  const lastError = useApp((s) => s.lastError);

  useEffect(() => {
    return window.guanzhao.chat.onEvent(handleStreamEvent);
  }, [handleStreamEvent]);

  return (
    <div className="app">
      <header className="topbar">
        <span className="brand">观照</span>
        <span className="subtitle">代码辅助阅读</span>
        <span className="spacer" />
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
