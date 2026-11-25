/**
 * 右侧辅助面板：大纲 / 问题 / 笔记 / 引用 四标签。
 */
import { useState } from "react";
import { useApp } from "../stores";
import { NotesPanel } from "./NotesPanel";
import { OutlinePanel } from "./OutlinePanel";
import { ProblemsPanel } from "./ProblemsPanel";
import { ReferencesPanel } from "./ReferencesPanel";

type Tab = "outline" | "problems" | "notes" | "references";

export function RightPanel() {
  const symbols = useApp((s) => s.currentSymbols);
  const diagnosticsByPath = useApp((s) => s.diagnosticsByPath);
  const notes = useApp((s) => s.notes);
  const references = useApp((s) => s.references);
  const problems = Object.values(diagnosticsByPath).reduce((n, ds) => n + ds.length, 0);
  const [tab, setTab] = useState<Tab>("outline");

  return (
    <div className="right-panel">
      <div className="tab-bar">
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
        <button className={tab === "notes" ? "tab active" : "tab"} onClick={() => setTab("notes")}>
          笔记<span className="tab-badge">{notes.length}</span>
        </button>
        <button
          className={tab === "references" ? "tab active" : "tab"}
          onClick={() => setTab("references")}
        >
          引用<span className="tab-badge">{references?.length ?? 0}</span>
        </button>
      </div>
      <div className="tab-body">
        {tab === "outline" && <OutlinePanel embedded />}
        {tab === "problems" && <ProblemsPanel embedded />}
        {tab === "notes" && <NotesPanel embedded />}
        {tab === "references" && <ReferencesPanel embedded />}
      </div>
    </div>
  );
}
