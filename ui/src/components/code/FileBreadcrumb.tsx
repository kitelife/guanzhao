import { useEffect, useRef, useState } from "react";
import { isCancellationReason } from "../../lib/errors";
import { useApp } from "../../stores/app";

interface OpenMenu {
  /** Directory of the clicked path segment; going back stops here */
  anchor: string;
  /** Directory currently being browsed in the dropdown */
  browse: string;
  /** Left offset (px) of the clicked segment inside the breadcrumb */
  left: number;
}

function baseName(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? path : path.slice(slash + 1);
}

function parentPath(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}

function FolderIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
      <path d="M1.8 4.2a1 1 0 0 1 1-1h3l1.3 1.4h6.1a1 1 0 0 1 1 1v6.2a1 1 0 0 1-1 1H2.8a1 1 0 0 1-1-1Z" />
    </svg>
  );
}

function FileIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
      <path d="M4 1.8h5l3 3v9.4H4Z" />
      <path d="M9 1.8v3h3" />
    </svg>
  );
}

/**
 * Editor breadcrumb: directory segments open a dropdown of that directory's entries.
 * Clicking a file entry opens it; clicking a directory entry drills into it.
 */
export function FileBreadcrumb({ path }: { path: string }) {
  const rootName = useApp((s) => s.rootName);
  const treeCache = useApp((s) => s.treeCache);
  const loadTree = useApp((s) => s.loadTree);
  const openFile = useApp((s) => s.openFile);
  const [open, setOpen] = useState<OpenMenu | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);

  const parts = path.split("/").filter(Boolean);
  const fileName = parts[parts.length - 1] ?? path;
  const dirs = parts.slice(0, -1).map((name, index) => ({
    name,
    path: parts.slice(0, index + 1).join("/"),
  }));
  const browse = open?.browse ?? null;
  const entries = browse !== null ? treeCache[browse] : undefined;

  useEffect(() => {
    setOpen(null);
  }, [path]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(null);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  useEffect(() => {
    if (!browse || treeCache[browse]) {
      setLoadFailed(false);
      return;
    }
    let cancelled = false;
    setLoadFailed(false);
    void loadTree(browse).catch((err) => {
      if (!cancelled && !isCancellationReason(err)) setLoadFailed(true);
    });
    return () => {
      cancelled = true;
    };
  }, [browse, treeCache, loadTree]);

  const toggleDir = (dirPath: string, left: number) => {
    setOpen((current) =>
      current?.anchor === dirPath ? null : { anchor: dirPath, browse: dirPath, left },
    );
  };

  const browseUp = () => {
    setOpen((current) => {
      if (!current) return current;
      const parent = parentPath(current.browse);
      if (parent.length < current.anchor.length) return current;
      return { ...current, browse: parent };
    });
  };

  const canGoUp = open !== null && open.browse !== open.anchor;

  return (
    <span className="path breadcrumb" ref={rootRef} title={path}>
      <span className="breadcrumb-crumbs">
        {dirs.map((dir) => (
          <span className="crumb-item" key={dir.path}>
            <button
              type="button"
              className={open?.anchor === dir.path ? "crumb dir active" : "crumb dir"}
              aria-haspopup="menu"
              aria-expanded={open?.anchor === dir.path}
              onClick={(event) => {
                const rootRect = rootRef.current?.getBoundingClientRect();
                const rootLeft = rootRect?.left ?? 0;
                const rawLeft = event.currentTarget.getBoundingClientRect().left - rootLeft;
                const left = Math.max(0, Math.min(rawLeft, window.innerWidth - rootLeft - 316));
                toggleDir(dir.path, left);
              }}
            >
              {dir.name}
            </button>
            <span className="crumb-sep">/</span>
          </span>
        ))}
        <span className="crumb-file">{fileName}</span>
      </span>
      {open && browse !== null && (
        <span className="breadcrumb-popover" style={{ left: open.left }} role="menu">
          <span className="breadcrumb-popover-head">
            {canGoUp && (
              <button
                type="button"
                className="breadcrumb-up"
                title="返回上级目录"
                aria-label="返回上级目录"
                onClick={browseUp}
              >
                ←
              </button>
            )}
            <span className="breadcrumb-popover-title" title={browse}>
              {baseName(browse) || browse || rootName || "项目"}
            </span>
          </span>
          <span className="breadcrumb-list">
            {loadFailed ? (
              <span className="breadcrumb-empty">无法读取该目录</span>
            ) : entries === undefined ? (
              <span className="breadcrumb-empty">加载中…</span>
            ) : entries.length === 0 ? (
              <span className="breadcrumb-empty">空目录</span>
            ) : (
              entries.map((entry) => (
                <button
                  type="button"
                  key={entry.path}
                  role="menuitem"
                  className={entry.kind === "directory" ? "breadcrumb-row dir" : "breadcrumb-row file"}
                  title={entry.path}
                  onClick={() => {
                    if (entry.kind === "directory") {
                      setOpen((current) => (current ? { ...current, browse: entry.path } : current));
                      return;
                    }
                    setOpen(null);
                    void openFile(entry.path);
                  }}
                >
                  <span className="breadcrumb-entry-icon">
                    {entry.kind === "directory" ? <FolderIcon /> : <FileIcon />}
                  </span>
                  <span className="breadcrumb-entry-name">{entry.name}</span>
                  {entry.kind === "directory" && <span className="breadcrumb-entry-arrow">›</span>}
                </button>
              ))
            )}
          </span>
        </span>
      )}
    </span>
  );
}
