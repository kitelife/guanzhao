/**
 * Keyword search dock: spans the files column and the editor column. Results are grouped
 * by file; double-clicking a hit opens the file and anchors the editor to that line.
 */
import {
  useEffect,
  useMemo,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import type { TextSearchMatch } from "@guanzhao/protocol";
import { useApp } from "../../stores/app";
import { FileTypeIcon } from "../files/file-icons";

const SEARCH_HEIGHT_KEY = "guanzhao.searchHeight";
const DEFAULT_SEARCH_HEIGHT = 260;
const MIN_SEARCH_HEIGHT = 120;

function clampSearchHeight(value: number): number {
  const max = typeof window === "undefined" ? 800 : Math.max(MIN_SEARCH_HEIGHT, window.innerHeight * 0.7);
  return Math.min(max, Math.max(MIN_SEARCH_HEIGHT, value));
}

function initialSearchHeight(): number {
  try {
    const saved = Number(localStorage.getItem(SEARCH_HEIGHT_KEY));
    return Number.isFinite(saved) && saved > 0 ? clampSearchHeight(saved) : DEFAULT_SEARCH_HEIGHT;
  } catch {
    return DEFAULT_SEARCH_HEIGHT;
  }
}

function Highlight({
  text,
  query,
  caseSensitive,
}: {
  text: string;
  query: string;
  caseSensitive: boolean;
}) {
  if (!query) return <>{text}</>;
  const hay = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  if (!needle) return <>{text}</>;
  const parts: ReactNode[] = [];
  let from = 0;
  let index = hay.indexOf(needle, from);
  while (index >= 0) {
    if (index > from) parts.push(text.slice(from, index));
    parts.push(<mark key={`${index}:${from}`}>{text.slice(index, index + query.length)}</mark>);
    from = index + query.length;
    index = hay.indexOf(needle, from);
  }
  if (parts.length === 0) return <>{text}</>;
  if (from < text.length) parts.push(text.slice(from));
  return <>{parts}</>;
}

function HitRow({ hit }: { hit: TextSearchMatch }) {
  const query = useApp((s) => s.searchQuery);
  const caseSensitive = useApp((s) => s.searchCaseSensitive);
  const openFileAt = useApp((s) => s.openFileAt);
  const [selected, setSelected] = useState(false);
  const display = hit.text.replace(/^[ \t]+/, "");
  return (
    <div
      className={`search-hit-row${selected ? " selected" : ""}`}
      title="双击打开并定位到该行"
      tabIndex={0}
      onClick={() => setSelected(true)}
      onDoubleClick={() => void openFileAt(hit.path, hit.line, hit.line)}
      onKeyDown={(event) => {
        if (event.key === "Enter") void openFileAt(hit.path, hit.line, hit.line);
      }}
    >
      <span className="search-hit-loc">L{hit.line + 1}</span>
      <span className="search-hit-text">
        <Highlight text={display} query={query.trim()} caseSensitive={caseSensitive} />
      </span>
    </div>
  );
}

export function SearchResultsPanel() {
  const open = useApp((s) => s.searchOpen);
  const query = useApp((s) => s.searchQuery);
  const dir = useApp((s) => s.searchDir);
  const caseSensitive = useApp((s) => s.searchCaseSensitive);
  const results = useApp((s) => s.searchResults);
  const truncated = useApp((s) => s.searchTruncated);
  const files = useApp((s) => s.searchFiles);
  const loading = useApp((s) => s.searchLoading);
  const error = useApp((s) => s.searchError);
  const runSearch = useApp((s) => s.runSearch);
  const closeSearch = useApp((s) => s.closeSearch);
  const [height, setHeight] = useState(initialSearchHeight);

  useEffect(() => {
    try {
      localStorage.setItem(SEARCH_HEIGHT_KEY, String(Math.round(height)));
    } catch {
      /* Ignore when writes are unavailable (e.g. private mode) */
    }
  }, [height]);

  const groups = useMemo(() => {
    const map = new Map<string, TextSearchMatch[]>();
    for (const hit of results) {
      const list = map.get(hit.path);
      if (list) list.push(hit);
      else map.set(hit.path, [hit]);
    }
    return [...map.entries()];
  }, [results]);

  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = height;
    const onMove = (e: PointerEvent) => {
      setHeight(clampSearchHeight(startHeight - (e.clientY - startY)));
    };
    const finish = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      document.body.classList.remove("resizing-search");
    };
    document.body.classList.add("resizing-search");
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  };

  if (!open) return null;

  const scopeLabel = dir ? dir : "整个项目";
  const summary = loading
    ? "搜索中…"
    : error
      ? "搜索失败"
      : `${results.length} 处匹配 · ${groups.length} 个文件${
          truncated ? `（已截断，仅扫描 ${files} 个文件）` : ""
        }`;

  return (
    <section className="search-results" style={{ height }}>
      <div
        className="search-resizer"
        role="separator"
        aria-orientation="horizontal"
        aria-label="调整搜索结果高度"
        title="拖动调整高度"
        onPointerDown={startResize}
      />
      <div className="search-results-head">
        <span className="search-results-title">搜索结果</span>
        <span className="search-results-scope" title={scopeLabel}>
          范围：{scopeLabel}
        </span>
        <span className={`search-results-summary${error ? " error" : ""}`}>
          {summary}
          {query.trim() && !loading && !error ? ` · “${query.trim()}”` : ""}
        </span>
        <span className="spacer" />
        {dir && (
          <button
            className="ghost"
            title="在打开的项目中搜索"
            onClick={() => void runSearch(query, "", caseSensitive)}
          >
            搜索整个项目
          </button>
        )}
        <button className="ghost" title="关闭搜索结果" onClick={closeSearch}>
          关闭
        </button>
      </div>
      <div className="search-results-body">
        {error ? (
          <div className="hint padded">搜索失败：{error}</div>
        ) : !query.trim() ? (
          <div className="hint padded">
            {dir ? `在「${dir}」中输入关键词开始搜索。` : "在左侧「文件」面板输入关键词开始搜索。"}
          </div>
        ) : results.length === 0 && !loading ? (
          <div className="hint padded">
            未在「{scopeLabel}」中找到「{query.trim()}」。
          </div>
        ) : (
          groups.map(([path, hits]) => (
            <div className="search-file-group" key={path}>
              <div className="search-file-head" title={path}>
                <FileTypeIcon name={path.slice(path.lastIndexOf("/") + 1)} size={13} />
                <span className="search-file-path">{path}</span>
                <span className="line-no">{hits.length}</span>
              </div>
              {hits.map((hit) => (
                <HitRow key={`${hit.path}:${hit.line}:${hit.column}`} hit={hit} />
              ))}
            </div>
          ))
        )}
      </div>
    </section>
  );
}
