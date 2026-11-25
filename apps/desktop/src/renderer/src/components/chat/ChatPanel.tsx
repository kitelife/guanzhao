/**
 * Chat panel: scope selection + question input + streaming Markdown rendering + session
 * history (design doc 5.7).
 *
 * UX goals:
 * - While streaming, an activity strip is always present (phase + elapsed time + stall
 *   detection), so "stuck vs. still running" is never ambiguous;
 * - When the content is at the bottom it auto-pins; after the user scrolls up it stops
 *   stealing scroll and offers a "back to latest" entry;
 * - User/AI messages use different bubbles and hierarchy, and answers offer follow-up
 *   actions such as copy and save-to-note.
 */
import { useEffect, useRef, useState } from "react";
import type { ReplayMessage, SessionMeta, SessionReplay } from "@guanzhao/protocol";
import { renderWithRefs } from "../../markdown/render";
import { useApp } from "../../stores/app";
import { ChatMessageView } from "./ChatMessageView";

const SUGGESTIONS = [
  "这段代码做了什么？",
  "有哪些潜在的 bug 或边界问题？",
  "解释这里的关键设计取舍",
];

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
    <div className={`msg msg-replay msg-${m.role}`}>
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
  const composing = useRef(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<SessionMeta[]>([]);
  const [viewing, setViewing] = useState<{ session: SessionMeta; replay: SessionReplay } | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const scrollToBottom = (smooth = false) => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  };

  // Follow new content only while the user stays at the bottom; keep position after scrolling up.
  useEffect(() => {
    if (!pinnedRef.current) return;
    const id = requestAnimationFrame(() => scrollToBottom());
    return () => cancelAnimationFrame(id);
  }, [messages, streaming]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    pinnedRef.current = distance < 56;
    setShowJump(distance > 160);
  };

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
    if (!q || streaming) return;
    setInput("");
    pinnedRef.current = true;
    setShowJump(false);
    void ask(q);
    requestAnimationFrame(() => scrollToBottom(true));
  };

  const useSuggestion = (text: string) => {
    setInput(text);
    inputRef.current?.focus();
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
      <div className="chat-scroll" ref={scrollRef} onScroll={handleScroll}>
        {messages.length === 0 && (
          <div className="chat-empty">
            <h4>针对当前代码提问</h4>
            <p>作用域「自动」：有选区 → 问选区；光标在函数内 → 问该函数；否则 → 问整个文件。</p>
            <p>回答可以存为笔记，之后按代码位置重新找回。</p>
            <div className="chat-suggestions">
              {SUGGESTIONS.map((text) => (
                <button key={text} className="suggestion" onClick={() => useSuggestion(text)}>
                  {text}
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map((m, i) => (
          <ChatMessageView
            key={i}
            message={m}
            streaming={streaming && i === messages.length - 1 && m.role === "assistant"}
            onSaveNote={
              m.role === "assistant" && m.content.trim() && !streaming
                ? () => beginNoteFromAnswer(i)
                : undefined
            }
          />
        ))}
      </div>
      {showJump && (
        <button
          className="jump-bottom"
          onClick={() => {
            pinnedRef.current = true;
            setShowJump(false);
            scrollToBottom(true);
          }}
        >
          {streaming ? "回到最新 ↓" : "回到底部 ↓"}
        </button>
      )}
      <div className="chat-composer">
        <div className="composer-box">
          <textarea
            ref={inputRef}
            rows={2}
            placeholder="针对代码提问…"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={() => {
              composing.current = false;
            }}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.shiftKey) return;
              // Enter that confirms an IME candidate (e.g. Chinese input) must not send;
              // wait for composition to end and press again.
              if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
              e.preventDefault();
              submit();
            }}
          />
          <div className="composer-bar">
            <span className="composer-hint">
              {streaming ? "回答生成中，可随时停止" : "Enter 发送 · Shift+Enter 换行"}
            </span>
            <div className="composer-actions">
              {streaming ? (
                <button className="stop-button" onClick={() => void abort()} title="中止本轮回答">
                  <span className="stop-icon" aria-hidden="true" />
                  停止
                </button>
              ) : (
                <button className="primary" disabled={!input.trim()} onClick={submit}>
                  发送
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
