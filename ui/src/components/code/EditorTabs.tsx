/**
 * Editor tabs: one tab per open document, kept in the order the user first opened them.
 * Tabs wrap onto multiple rows instead of scrolling horizontally.
 */
import { useApp } from "../../stores/app";

function baseName(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? path : path.slice(slash + 1);
}

export function EditorTabs() {
  const openDocs = useApp((s) => s.openDocs);
  const activePath = useApp((s) => s.currentDoc?.path ?? null);
  const openFile = useApp((s) => s.openFile);
  const closeDoc = useApp((s) => s.closeDoc);
  if (openDocs.length === 0) return null;

  return (
    <div className="editor-tabs" role="tablist" aria-label="已打开的文件">
      {openDocs.map((doc) => {
        const name = baseName(doc.path);
        const active = doc.path === activePath;
        return (
          <div
            key={doc.path}
            className={active ? "editor-tab active" : "editor-tab"}
            role="presentation"
          >
            <button
              type="button"
              role="tab"
              aria-selected={active}
              className="editor-tab-main"
              title={doc.path}
              onClick={() => void openFile(doc.path)}
            >
              <span className="editor-tab-name">{name}</span>
            </button>
            <button
              type="button"
              className="editor-tab-close"
              title={`关闭 ${name}`}
              aria-label={`关闭 ${name}`}
              onClick={(e) => {
                e.stopPropagation();
                void closeDoc(doc.path);
              }}
            >
              <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                <path d="M3 3l6 6M9 3l-6 6" />
              </svg>
            </button>
          </div>
        );
      })}
    </div>
  );
}
