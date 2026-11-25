/**
 * 对话面板：作用域选择 + 提问输入 + 流式 Markdown 渲染 + 历史会话（设计文档 5.7）。
 */
import { useState } from "react";
import Markdown from "react-markdown";
import type { SessionMeta, StoredMessage } from "@guanzhao/protocol";
import { useApp } from "../stores";

/** [path:start-end] 引用 → 可点击跳转到行并高亮（urlTransform 放行 ref: 协议） */
function renderWithRefs(content: string) {
  return (
    <Markdown
      urlTransform={(url) => url}
      components={{
        a: ({ children, href }) => {
          if (href?.startsWith("ref:")) {
            const spec = href.slice(4);
            const m = spec.match(/^(.+):(\d+)-(\d+)$/);
            const jump = () => {
              if (m) {
                void useApp.getState().openFileAt(m[1], Number(m[2]) - 1, Number(m[3]) - 1);
              } else {
                void useApp.getState().openFile(spec.split(":")[0]);
              }
            };
            return (
              <span
                className="code-ref"
                title="点击跳转到源码"
                onClick={jump}
              >
                {children}
              </span>
            );
          }
          return <a href={href}>{children}</a>;
        },
      }}
    >
      {content.replace(/\[([\w./\\-]+:\d+-\d+)\]/g, "[$1](ref:$1)")}
    </Markdown>
  );
}

export function ChatPanel() {
  const messages = useApp((s) => s.messages);
  const streaming = useApp((s) => s.streaming);
  const ask = useApp((s) => s.ask);
  const pendingScope = useApp((s) => s.pendingScope);
  const setPendingScope = useApp((s) => s.setPendingScope);
  const [input, setInput] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<SessionMeta[]>([]);
  const [viewing, setViewing] = useState<{ session: SessionMeta; messages: StoredMessage[] } | null>(null);

  const openHistory = async () => {
    const next = !historyOpen;
    setHistoryOpen(next);
    if (next) setHistory(await window.guanzhao.chat.listSessions());
  };

  const openSession = async (s: SessionMeta) => {
    const msgs = await window.guanzhao.chat.listMessages(s.id);
    setViewing({ session: s, messages: msgs });
  };

  const submit = () => {
    const q = input.trim();
    if (!q) return;
    setInput("");
    void ask(q);
  };

  return (
    <div className="panel chat-panel">
      <div className="panel-title">
        提问
        <select
          className="scope-select"
          value={pendingScope}
          onChange={(e) => setPendingScope(e.target.value as "auto" | "file" | "project")}
          title="提问作用域"
        >
          <option value="auto">自动（选区/函数）</option>
          <option value="file">当前文件</option>
          <option value="project">整个项目</option>
        </select>
        <button className="ghost" onClick={() => void openHistory()} title="历史会话">
          历史
        </button>
      </div>
      {historyOpen && (
        <div className="history-list">
          {history.length === 0 ? (
            <div className="hint padded">暂无历史会话</div>
          ) : (
            history.map((s) => (
              <div key={s.id} className="history-row" onClick={() => void openSession(s)}>
                <span className="history-title">{s.title}</span>
                <span className="line-no">{new Date(s.createdAt).toLocaleDateString()}</span>
              </div>
            ))
          )}
        </div>
      )}
      {viewing && (
        <div className="history-view">
          <div className="panel-title">
            <span className="history-title">{viewing.session.title}</span>
            <button className="ghost" onClick={() => setViewing(null)}>
              返回当前对话
            </button>
          </div>
          <div className="chat-scroll">
            {viewing.messages.map((m) => (
              <div key={m.id} className={`msg msg-${m.role}`}>
                <div className="msg-role">{m.role === "user" ? "你" : "AI"}</div>
                <div className="msg-body">
                  {m.role === "user" ? <p>{m.content}</p> : renderWithRefs(m.content)}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      <div className="chat-scroll">
        {messages.length === 0 && (
          <div className="hint padded">
            打开文件后提问。作用域"自动"模式：
            <br />
            · 有选区 → 对选中代码块提问
            <br />
            · 光标在函数内 → 对该函数提问
            <br />
            · 否则 → 对当前文件提问
          </div>
        )}
        {messages.map((m, i) => (
          <div key={i} className={`msg msg-${m.role}`}>
            <div className="msg-role">{m.role === "user" ? "你" : "AI"}</div>
            <div className="msg-body">
              {m.role === "user" ? <p>{m.content}</p> : renderWithRefs(m.content)}
              {m.tools && m.tools.length > 0 && (
                <div className="msg-tools">
                  {m.tools.map((t, j) => (
                    <span key={j} className="tool-chip">
                      {t}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
      <div className="chat-input">
        <textarea
          rows={3}
          placeholder="针对代码提问…（Enter 发送，Shift+Enter 换行）"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
        />
        <button className="primary" disabled={streaming} onClick={submit}>
          {streaming ? "生成中…" : "发送"}
        </button>
      </div>
    </div>
  );
}
