/**
 * 对话面板：作用域选择 + 提问输入 + 流式 Markdown 渲染 + 历史会话（设计文档 5.7）。
 * M4：历史会话走 pi JSONL 完整回放（含工具/思考/压缩），回答可一键存为项目笔记。
 */
import { useState } from "react";
import Markdown from "react-markdown";
import type { ReplayMessage, SessionMeta, SessionReplay } from "@guanzhao/protocol";
import { useApp } from "../stores";

/**
 * `[path:start-end]` 引用 → 可点击跳转到行并高亮。
 *
 * 两个必须注意的点：
 * 1. 只能在代码围栏外的正文里做替换 —— 否则代码块中的 `[a.ts:1-2]` 会被改写，
 *    渲染出可见的 `[...](ref:...)` 垃圾文本；
 * 2. `urlTransform` 不能直接放行任意 URL，否则模型输出的 `javascript:` 链接
 *    点击后会在渲染进程执行脚本（渲染进程持有完整 IPC 白名单）。
 */
const REF_PATTERN = /\[([\w./\\-]+:\d+-\d+)\]/g;
const INLINE_CODE = /(`[^`]*`)/g;
const SAFE_URL = /^(ref:|https?:|mailto:|#)/i;

function linkifyRefs(markdown: string): string {
  let inFence = false;
  return markdown
    .split("\n")
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) {
        inFence = !inFence;
        return line;
      }
      if (inFence) return line;
      // 行内代码段保持原样
      return line
        .split(INLINE_CODE)
        .map((part, i) => (i % 2 === 1 ? part : part.replace(REF_PATTERN, "[$1](ref:$1)")))
        .join("");
    })
    .join("\n");
}

function renderWithRefs(content: string) {
  return (
    <Markdown
      urlTransform={(url) => (SAFE_URL.test(url) ? url : "")}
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
              <span className="code-ref" title="点击跳转到源码" onClick={jump}>
                {children}
              </span>
            );
          }
          // 外部链接交给系统浏览器（主进程 setWindowOpenHandler 已拦截）
          return (
            <a href={href} target="_blank" rel="noreferrer">
              {children}
            </a>
          );
        },
      }}
    >
      {linkifyRefs(content)}
    </Markdown>
  );
}

function ReplayMessageView({ m }: { m: ReplayMessage }) {
  if (m.role === "toolResult") {
    return (
      <div className="msg msg-tool">
        <details>
          <summary>
            <span className={m.isError ? "tool-chip tool-error" : "tool-chip"}>
              {m.toolName ?? "tool"} 结果{m.isError ? "（失败）" : ""}
            </span>
          </summary>
          <pre className="tool-output">{m.content}</pre>
        </details>
      </div>
    );
  }
  if (m.role === "system") {
    return (
      <div className="msg msg-system">
        <div className="msg-role">系统</div>
        <div className="msg-body">{renderWithRefs(m.content)}</div>
      </div>
    );
  }
  return (
    <div className={`msg msg-${m.role}`}>
      <div className="msg-role">
        {m.role === "user" ? "你" : "AI"}
        {m.model && <span className="msg-model">{m.model}</span>}
      </div>
      {m.thinking && (
        <details className="msg-thinking">
          <summary>思考过程</summary>
          <pre>{m.thinking}</pre>
        </details>
      )}
      {m.toolCalls && m.toolCalls.length > 0 && (
        <div className="msg-tools">
          {m.toolCalls.map((t) => (
            <span key={t.id} className="tool-chip" title={t.arguments}>
              {t.name}
            </span>
          ))}
        </div>
      )}
      <div className="msg-body">{renderWithRefs(m.content)}</div>
    </div>
  );
}

export function ChatPanel() {
  const messages = useApp((s) => s.messages);
  const streaming = useApp((s) => s.streaming);
  const ask = useApp((s) => s.ask);
  const abort = useApp((s) => s.abort);
  const newConversation = useApp((s) => s.newConversation);
  const resumeSession = useApp((s) => s.resumeSession);
  const beginNoteFromAnswer = useApp((s) => s.beginNoteFromAnswer);
  const pendingScope = useApp((s) => s.pendingScope);
  const setPendingScope = useApp((s) => s.setPendingScope);
  const [input, setInput] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<SessionMeta[]>([]);
  const [viewing, setViewing] = useState<{ session: SessionMeta; replay: SessionReplay } | null>(null);

  const openHistory = async () => {
    const next = !historyOpen;
    setHistoryOpen(next);
    if (next) setHistory(await window.guanzhao.chat.listSessions());
  };

  const openSession = async (s: SessionMeta) => {
    try {
      setViewing({ session: s, replay: await window.guanzhao.chat.replay(s.id) });
    } catch {
      const msgs = await window.guanzhao.chat.listMessages(s.id);
      setViewing({
        session: s,
        replay: {
          sessionId: s.id,
          title: s.title,
          fromIndex: true,
          messages: msgs.map((m) => ({
            id: m.id,
            role: m.role === "user" ? "user" : "assistant",
            content: m.content,
            timestamp: m.createdAt,
          })),
        },
      });
    }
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
        <button className="ghost" onClick={newConversation} disabled={streaming} title="清空当前对话上下文">
          新对话
        </button>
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
            <span className="history-title">{viewing.replay.title || viewing.session.title}</span>
            <span className="badge">{viewing.replay.fromIndex ? "索引快照" : "完整回放"}</span>
            {viewing.replay.usage && viewing.replay.usage.total > 0 && (
              <span className="hint">
                {viewing.replay.usage.total} tokens · ${viewing.replay.usage.cost.toFixed(4)}
              </span>
            )}
            {!viewing.replay.fromIndex && (
              <button
                className="ghost"
                title="恢复该会话的 pi 上下文并继续提问"
                onClick={() => {
                  const live = viewing.replay.messages.flatMap((m) =>
                    (m.role === "user" || m.role === "assistant") && m.content.trim()
                      ? [{ role: m.role as "user" | "assistant", content: m.content }]
                      : [],
                  );
                  resumeSession(viewing.session.id, live);
                  setViewing(null);
                  setHistoryOpen(false);
                }}
              >
                继续此会话
              </button>
            )}
            <button className="ghost" onClick={() => setViewing(null)}>
              返回当前对话
            </button>
          </div>
          <div className="chat-scroll">
            {viewing.replay.messages.length === 0 ? (
              <div className="hint padded">该会话没有可回放的消息</div>
            ) : (
              viewing.replay.messages.map((m) => <ReplayMessageView key={m.id} m={m} />)
            )}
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
              {m.role === "assistant" && m.content.trim() && !streaming && (
                <div className="msg-actions">
                  <button className="ghost" onClick={() => beginNoteFromAnswer(i)}>
                    存为笔记
                  </button>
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
        {streaming && (
          <button className="ghost" onClick={() => void abort()} title="中止本轮回答">
            停止
          </button>
        )}
      </div>
    </div>
  );
}
