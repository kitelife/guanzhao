/**
 * Editor tabs: one tab per open document, kept in the order the user first opened them.
 * The strip stays on a single compact row and scrolls horizontally, so opening many files
 * never eats editor height (the active tab is scrolled into view automatically).
 */
import { useEffect, useRef } from "react";
import { useApp } from "../../stores/app";
import { FileTypeIcon } from "../files/file-icons";

function baseName(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? path : path.slice(slash + 1);
}

export function EditorTabs() {
  const openDocs = useApp((s) => s.openDocs);
  const activePath = useApp((s) => s.currentDoc?.path ?? null);
  const openFile = useApp((s) => s.openFile);
  const closeDoc = useApp((s) => s.closeDoc);
  const tabLayout = useApp((s) => s.tabLayout);
  const stripRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (tabLayout !== "single") return;
    const active = stripRef.current?.querySelector<HTMLElement>(".editor-tab.active");
    active?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activePath, tabLayout]);

  if (openDocs.length === 0) return null;

  return (
    <div
      className={tabLayout === "wrap" ? "editor-tabs wrap" : "editor-tabs"}
      role="tablist"
      aria-label="已打开的文件"
      ref={stripRef}
      onWheel={(event) => {
        if (tabLayout !== "single") return;
        const strip = event.currentTarget;
        if (strip.scrollWidth <= strip.clientWidth) return;
        if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
        strip.scrollLeft += event.deltaY;
      }}
    >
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
              <FileTypeIcon name={name} language={doc.language} size={13} />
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
