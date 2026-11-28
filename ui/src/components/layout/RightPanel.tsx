/**
 * Side panel: four tabs — Files / Outline / Problems / References — defaulting to the
 * project file tree; notes have moved into the chat column.
 */
import { useState } from "react";
import { useApp } from "../../stores/app";
import { FileTree } from "../files/FileTree";
import { OutlinePanel } from "../code/OutlinePanel";
import { ProblemsPanel } from "../code/ProblemsPanel";
import { ReferencesPanel } from "../code/ReferencesPanel";

type Tab = "files" | "outline" | "problems" | "references";

export function RightPanel() {
  const rootName = useApp((s) => s.rootName);
  const symbols = useApp((s) => s.currentSymbols);
  const diagnosticsByPath = useApp((s) => s.diagnosticsByPath);
  const openDocs = useApp((s) => s.openDocs);
  const references = useApp((s) => s.references);
  const openPaths = new Set(openDocs.map((doc) => doc.path));
  const problems = Object.entries(diagnosticsByPath).reduce(
    (n, [path, ds]) => (openPaths.has(path) ? n + ds.length : n),
    0,
  );
  const [tab, setTab] = useState<Tab>("files");

  return (
    <div className="right-panel">
      <div className="tab-bar">
        <button
          className={tab === "files" ? "tab active" : "tab"}
          title={rootName ?? "项目目录树"}
          onClick={() => setTab("files")}
        >
          文件
        </button>
        <button
          className={tab === "outline" ? "tab active" : "tab"}
          onClick={() => setTab("outline")}
        >
          大纲<span className="tab-badge">{symbols.length}</span>
        </button>
        <button
          className={tab === "problems" ? "tab active" : "tab"}
          onClick={() => setTab("problems")}
        >
          问题<span className="tab-badge">{problems}</span>
        </button>
        <button
          className={tab === "references" ? "tab active" : "tab"}
          onClick={() => setTab("references")}
        >
          引用<span className="tab-badge">{references?.length ?? 0}</span>
        </button>
      </div>
      <div className="tab-body">
        {tab === "files" && <FileTree />}
        {tab === "outline" && <OutlinePanel embedded />}
        {tab === "problems" && <ProblemsPanel embedded />}
        {tab === "references" && <ReferencesPanel embedded />}
      </div>
    </div>
  );
}
