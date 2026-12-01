import { useEffect, useRef, useState } from "react";
import type { FileNode } from "@guanzhao/protocol";
import { useApp } from "../../stores/app";
import { DirTypeIcon, FileTypeIcon } from "./file-icons";

function SearchBar() {
  const searchQuery = useApp((s) => s.searchQuery);
  const searchDir = useApp((s) => s.searchDir);
  const caseSensitive = useApp((s) => s.searchCaseSensitive);
  const runSearch = useApp((s) => s.runSearch);
  const setSearchDir = useApp((s) => s.setSearchDir);
  const [value, setValue] = useState(searchQuery);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    setValue(searchQuery);
  }, [searchQuery]);

  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const schedule = (next: string) => {
    setValue(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void runSearch(next), 250);
  };

  const submit = () => {
    if (timer.current) clearTimeout(timer.current);
    void runSearch(value);
  };

  return (
    <div className="file-search">
      <div className="file-search-input">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <circle cx="10.5" cy="10.5" r="6.5" />
          <path d="m15.5 15.5 4 4" />
        </svg>
        <input
          value={value}
          placeholder={searchDir ? `在 ${searchDir} 中搜索` : "搜索整个项目的代码"}
          aria-label="搜索代码关键词"
          onChange={(event) => schedule(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              submit();
            }
            if (event.key === "Escape") {
              event.preventDefault();
              if (timer.current) clearTimeout(timer.current);
              setValue("");
              void runSearch("");
            }
          }}
        />
        <button
          className={`search-case${caseSensitive ? " active" : ""}`}
          title={caseSensitive ? "区分大小写（点击关闭）" : "忽略大小写（点击区分）"}
          aria-pressed={caseSensitive}
          onClick={() => void runSearch(value, searchDir, !caseSensitive)}
        >
          Aa
        </button>
      </div>
      <div className="file-search-scope">
        <span
          className="scope-label"
          title={
            searchDir
              ? `搜索范围：${searchDir}（点击目录行的放大镜可切换目录）`
              : "搜索范围：整个项目（点击目录行的放大镜可限定目录）"
          }
        >
          范围：{searchDir || "整个项目"}
        </span>
        {searchDir && (
          <button
            className="ghost scope-reset"
            title="切换为整个项目"
            onClick={() => setSearchDir("")}
          >
            整个项目
          </button>
        )}
      </div>
    </div>
  );
}

function Node({ node, depth }: { node: FileNode; depth: number }) {
  const expanded = useApp((s) => s.expanded[node.path]);
  const children = useApp((s) => s.treeCache[node.path]);
  const toggleDir = useApp((s) => s.toggleDir);
  const openFile = useApp((s) => s.openFile);
  const setSearchDir = useApp((s) => s.setSearchDir);
  const currentDoc = useApp((s) => s.currentDoc);
  const searchDir = useApp((s) => s.searchDir);
  const active = currentDoc?.path === node.path;

  if (node.kind === "directory") {
    return (
      <div>
        <div
          className={`tree-row dir${searchDir === node.path ? " search-scope" : ""}`}
          style={{ paddingLeft: 8 + depth * 14 }}
          onClick={() => void toggleDir(node.path)}
        >
          <span className="chevron">{expanded ? "▾" : "▸"}</span>
          <DirTypeIcon name={node.name} expanded={!!expanded} />
          <span className="file-name">{node.name}</span>
          <button
            className="tree-action"
            title={`在 ${node.path} 中搜索`}
            aria-label={`在 ${node.path} 中搜索`}
            onClick={(event) => {
              event.stopPropagation();
              setSearchDir(node.path);
            }}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <circle cx="10.5" cy="10.5" r="6.5" />
              <path d="m15.5 15.5 4 4" />
            </svg>
          </button>
        </div>
        {expanded &&
          (children ?? []).map((c) => <Node key={c.path} node={c} depth={depth + 1} />)}
      </div>
    );
  }
  return (
    <div
      className={`tree-row file${active ? " active" : ""}`}
      style={{ paddingLeft: 8 + depth * 14 }}
      onClick={() => void openFile(node.path)}
    >
      <FileTypeIcon name={node.name} language={node.language} />
      <span className="file-name">{node.name}</span>
    </div>
  );
}

export function FileTree() {
  const rootName = useApp((s) => s.rootName);
  const roots = useApp((s) => s.treeCache[""]);
  const openWorkspace = useApp((s) => s.openWorkspace);

  if (!rootName) {
    return (
      <div className="panel-empty">
        <p>尚未打开项目</p>
        <button className="primary" onClick={() => void openWorkspace()}>
          打开项目目录
        </button>
      </div>
    );
  }
  return (
    <div className="panel">
      <SearchBar />
      <div className="tree-scroll file-tree-scroll">
        {(roots ?? []).map((n) => (
          <Node key={n.path} node={n} depth={0} />
        ))}
      </div>
    </div>
  );
}
