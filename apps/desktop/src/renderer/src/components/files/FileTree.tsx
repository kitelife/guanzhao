import type { FileNode } from "@guanzhao/protocol";
import { useApp } from "../../stores/app";

function Node({ node, depth }: { node: FileNode; depth: number }) {
  const expanded = useApp((s) => s.expanded[node.path]);
  const children = useApp((s) => s.treeCache[node.path]);
  const toggleDir = useApp((s) => s.toggleDir);
  const openFile = useApp((s) => s.openFile);
  const currentDoc = useApp((s) => s.currentDoc);
  const active = currentDoc?.path === node.path;

  if (node.kind === "directory") {
    return (
      <div>
        <div
          className="tree-row dir"
          style={{ paddingLeft: 8 + depth * 14 }}
          onClick={() => void toggleDir(node.path)}
        >
          <span className="chevron">{expanded ? "▾" : "▸"}</span>
          <span>{node.name}</span>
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
      <div className="panel-title">{rootName}</div>
      <div className="tree-scroll">
        {(roots ?? []).map((n) => (
          <Node key={n.path} node={n} depth={0} />
        ))}
      </div>
    </div>
  );
}
