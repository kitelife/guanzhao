/**
 * 右侧辅助面板（M4）：大纲 / 问题 / 笔记 三标签，替代原先的上下分栏。
 */
import { useState } from "react";
import { useApp } from "../stores";
import { NotesPanel } from "./NotesPanel";
import { OutlinePanel } from "./OutlinePanel";
import { ProblemsPanel } from "./ProblemsPanel";

type Tab = "outline" | "problems" | "notes";

export function RightPanel() {
  const symbols = useApp((s) => s.currentSymbols);
  const diagnosticsByPath = useApp((s) => s.diagnosticsByPath);
  const notes = useApp((s) => s.notes);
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
      </div>
      <div className="tab-body">
        {tab === "outline" && <OutlinePanel embedded />}
        {tab === "problems" && <ProblemsPanel embedded />}
        {tab === "notes" && <NotesPanel embedded />}
      </div>
    </div>
  );
}
