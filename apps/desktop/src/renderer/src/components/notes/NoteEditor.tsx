/**
 * Note editor (M4): create/edit notes with code anchors and AI Q&A provenance.
 */
import { useApp } from "../../stores/app";

export function NoteEditor() {
  const draft = useApp((s) => s.noteDraft);
  const update = useApp((s) => s.updateNoteDraft);
  const cancel = useApp((s) => s.cancelNoteDraft);
  const save = useApp((s) => s.saveNoteDraft);
  if (!draft) return null;

  return (
    <div className="modal-overlay" onClick={cancel}>
      <div
        className="note-editor"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape") cancel();
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") void save();
        }}
      >
        <div className="panel-title">
          {draft.mode === "edit" ? "编辑笔记" : "新建笔记"}
          <span className="spacer" />
          <button className="ghost" onClick={cancel}>
            关闭
          </button>
        </div>
        <div className="note-editor-body">
          <div className="note-anchor">
            锚点：
            {draft.anchor ? (
              <code>
                {draft.anchor.path}:{draft.anchor.startLine + 1}-{draft.anchor.endLine + 1}
              </code>
            ) : (
              <span className="hint">项目级</span>
            )}
            {draft.question && <span className="badge">来自 AI 问答</span>}
          </div>
          <label className="field">
            <span>标题</span>
            <input
              autoFocus
              value={draft.title}
              onChange={(e) => update({ title: e.target.value })}
              placeholder="一句话概括这条笔记"
            />
          </label>
          <label className="field">
            <span>标签（逗号分隔）</span>
            <input
              value={draft.tags}
              onChange={(e) => update({ tags: e.target.value })}
              placeholder="如：架构, 待确认"
            />
          </label>
          <label className="field">
            <span>正文（Markdown）</span>
            <textarea
              rows={12}
              value={draft.body}
              onChange={(e) => update({ body: e.target.value })}
              placeholder="记录理解、疑问或结论…"
            />
          </label>
          {draft.question && (
            <details className="note-source">
              <summary>AI 问答原文</summary>
              <div className="note-source-q">问：{draft.question}</div>
              <div className="note-source-a">答：{draft.answer ?? ""}</div>
            </details>
          )}
        </div>
        <div className="note-editor-footer">
          <span className="hint">Ctrl/⌘ + Enter 保存 · Esc 关闭</span>
          <span className="spacer" />
          <button className="ghost" onClick={cancel}>
            取消
          </button>
          <button className="primary" onClick={() => void save()}>
            保存
          </button>
        </div>
      </div>
    </div>
  );
}
