/**
 * 对话面板：作用域选择 + 提问输入 + 流式 Markdown 渲染（设计文档 5.7）。
 */
import { useState } from "react";
import Markdown from "react-markdown";
import { useApp } from "../stores";

/** [path:start-end] 引用 → 可点击跳转（urlTransform 放行 ref: 协议） */
function renderWithRefs(content: string) {
  return (
    <Markdown
      urlTransform={(url) => url}
      components={{
        a: ({ children, href }) => {
          if (href?.startsWith("ref:")) {
            const spec = href.slice(4);
            const filePath = spec.split(":")[0];
            return (
              <span
                className="code-ref"
                title="点击跳转到源码"
                onClick={() => void useApp.getState().openFile(filePath)}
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
      </div>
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
