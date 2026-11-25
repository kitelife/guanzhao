/**
 * Notes panel (M4): browse/edit/delete project notes; clicking one jumps to its anchor code.
 */
import { useMemo, useState } from "react";
import type { CodeNote } from "@guanzhao/protocol";
import { useApp } from "../../stores/app";

function anchorLabel(note: CodeNote): string {
  if (!note.anchor) return "项目级";
  return `${note.anchor.path}:${note.anchor.startLine + 1}-${note.anchor.endLine + 1}`;
}

export function NotesPanel({ embedded = false }: { embedded?: boolean }) {
  const notes = useApp((s) => s.notes);
  const currentDoc = useApp((s) => s.currentDoc);
  const openFileAt = useApp((s) => s.openFileAt);
  const beginEditNote = useApp((s) => s.beginEditNote);
  const deleteNote = useApp((s) => s.deleteNote);
  const beginNoteFromSelection = useApp((s) => s.beginNoteFromSelection);
  const [scope, setScope] = useState<"current" | "all">("all");

  const filtered = useMemo(() => {
    if (scope === "current" && currentDoc) {
      return notes.filter((n) => n.anchor?.path === currentDoc.path);
    }
    return notes;
  }, [notes, currentDoc, scope]);

  return (
    <div className="panel notes-panel">
      {!embedded && (
        <div className="panel-title">
          笔记
          <button className="ghost" disabled={!currentDoc} onClick={beginNoteFromSelection}>
            ＋
          </button>
        </div>
      )}
      <div className="notes-toolbar">
        <select
          className="scope-select"
          value={scope}
          onChange={(e) => setScope(e.target.value as "current" | "all")}
        >
          <option value="all">全部笔记</option>
          <option value="current" disabled={!currentDoc}>
            当前文件
          </option>
        </select>
        <button className="ghost" disabled={!currentDoc} onClick={beginNoteFromSelection}>
          新建笔记
        </button>
      </div>
      <div className="tree-scroll">
        {filtered.length === 0 ? (
          <div className="hint padded">
            暂无笔记。选中代码后点击「新建笔记」，或在回答下方「存为笔记」。
            <br />
            笔记保存在项目根目录 <code>.guanzhao/notes.json</code>，随代码库共享。
          </div>
        ) : (
          filtered.map((note) => (
            <div
              key={note.id}
              className="note-row"
              onClick={() => {
                if (note.anchor) {
                  void openFileAt(note.anchor.path, note.anchor.startLine, note.anchor.endLine);
                }
              }}
              title={note.anchor ? "点击跳转到代码位置" : undefined}
            >
              <div className="note-row-head">
                <span className="note-title">{note.title}</span>
                <span className="note-loc">{anchorLabel(note)}</span>
              </div>
              {note.body && <div className="note-body">{note.body.slice(0, 180)}</div>}
              <div className="note-meta">
                <span>{new Date(note.updatedAt).toLocaleString()}</span>
                {note.tags.map((t) => (
                  <span key={t} className="note-tag">
                    #{t}
                  </span>
                ))}
                <span className="note-actions">
                  <button
                    className="ghost"
                    onClick={(e) => {
                      e.stopPropagation();
                      beginEditNote(note);
                    }}
                  >
                    编辑
                  </button>
                  <button
                    className="ghost"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (window.confirm(`删除笔记「${note.title}」？`)) void deleteNote(note.id);
                    }}
                  >
                    删除
                  </button>
                </span>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
