/**
 * Right chat column: two tabs, Ask / Notes, defaulting to Ask.
 * Both panels stay mounted, so switching to Notes doesn't lose typed questions or
 * in-flight answers.
 */
import { useState } from "react";
import { useApp } from "../../stores/app";
import { ChatPanel } from "./ChatPanel";
import { NotesPanel } from "../notes/NotesPanel";

type Tab = "ask" | "notes";

export function ChatColumn() {
  const notes = useApp((s) => s.notes);
  const [tab, setTab] = useState<Tab>("ask");

  return (
    <div className="chat-column">
      <div className="tab-bar">
        <button
          className={tab === "ask" ? "tab active" : "tab"}
          onClick={() => setTab("ask")}
        >
          提问
        </button>
        <button
          className={tab === "notes" ? "tab active" : "tab"}
          onClick={() => setTab("notes")}
        >
          笔记<span className="tab-badge">{notes.length}</span>
        </button>
      </div>
      <div className={tab === "ask" ? "tab-body" : "tab-body is-hidden"}>
        <ChatPanel />
      </div>
      <div className={tab === "notes" ? "tab-body" : "tab-body is-hidden"}>
        <NotesPanel embedded />
      </div>
    </div>
  );
}
