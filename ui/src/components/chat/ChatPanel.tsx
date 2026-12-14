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
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReplayMessage, SessionMeta, SessionReplay } from "@guanzhao/protocol";
import { renderWithRefs } from "../../markdown/render";
import { useApp } from "../../stores/app";
import type { ChatMessage } from "../../stores/app";
import { ChatMessageView } from "./ChatMessageView";
import { ScopeChip } from "./ScopeChip";
import { anchorFromScopeJson, describeAutoScope } from "../../lib/ask-scope";
import { messagesFromReplay } from "../../lib/chat-replay";
import { activeMention, applyMention, filterMentionPaths } from "../../lib/mentions";
import type { MentionToken } from "../../lib/mentions";

const SUGGESTIONS = [
  "这段代码做了什么？",
  "有哪些潜在的 bug 或边界问题？",
  "解释这里的关键设计取舍",
];

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** Minute-level display; keeps the full timestamp in the row's tooltip. */
function excerpt(text: string, max = 90): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function baseName(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? path : path.slice(slash + 1);
}

function formatSessionTime(timestamp: number): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) return `今天 ${time}`;
  const day = `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  return date.getFullYear() === now.getFullYear()
    ? `${day} ${time}`
    : `${date.getFullYear()}-${day} ${time}`;
}

function ReplayMessageView({
  m,
  onFollowUp,
  onSaveNote,
}: {
  m: ReplayMessage;
  onFollowUp?: () => void;
  onSaveNote?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(m.content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* Fail silently when the clipboard is unavailable; don't interrupt reading */
    }
  };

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
  const anchor = m.role === "user" ? anchorFromScopeJson(m.scopeJson) : null;
  return (
    <div className={`msg msg-replay msg-${m.role}`}>
      <div className="msg-role">
        {anchor && (
          <ScopeChip path={anchor.path} startLine={anchor.startLine} endLine={anchor.endLine} />
        )}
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
      {m.role === "assistant" && m.content.trim() && (
        <div className="msg-actions">
          {onFollowUp && (
            <button className="msg-action" onClick={onFollowUp}>
              追问
            </button>
          )}
          <button className="msg-action" onClick={() => void copy()}>
            {copied ? "已复制" : "复制"}
          </button>
          {onSaveNote && (
            <button className="msg-action" onClick={onSaveNote}>
              存为笔记
            </button>
          )}
        </div>
      )}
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
  const beginNoteFromQa = useApp((s) => s.beginNoteFromQa);
  const pendingScope = useApp((s) => s.pendingScope);
  const setPendingScope = useApp((s) => s.setPendingScope);
  const currentDoc = useApp((s) => s.currentDoc);
  const selection = useApp((s) => s.selection);
  const rootPath = useApp((s) => s.rootPath);
  const [input, setInput] = useState("");
  const composing = useRef(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<SessionMeta[]>([]);
  const [viewing, setViewing] = useState<{ session: SessionMeta; replay: SessionReplay } | null>(null);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [followUp, setFollowUp] = useState<{ index: number; content: string } | null>(null);
  const [mention, setMention] = useState<MentionToken | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionPaths, setMentionPaths] = useState<string[] | null>(null);
  const mentionCache = useRef<{ root: string; paths: string[] } | null>(null);
  const mentionMenuRef = useRef<HTMLDivElement>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const selectedScope = useMemo(
    () => (selection ? describeAutoScope(currentDoc, selection, 0, []) : null),
    [currentDoc, selection],
  );
  const inputPlaceholder =
    pendingScope === "file"
      ? "针对当前文件提问…"
      : pendingScope === "project"
        ? "针对整个项目提问…"
        : selectedScope
          ? `针对已选代码（${baseName(selectedScope.path)}:L${selectedScope.startLine + 1}-L${selectedScope.endLine + 1}）提问…`
          : "针对代码提问…";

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

  // A project switch swaps the whole conversation: history previews and follow-up targets
  // from the previous project must not leak into (or resume into) the new one.
  useEffect(() => {
    setViewing(null);
    setHistoryOpen(false);
    setFollowUp(null);
    setMention(null);
    setMentionPaths(null);
    mentionCache.current = null;
  }, [rootPath]);

  // File edits/creates must show up in @ suggestions without reopening the project.
  useEffect(() => {
    return window.guanzhao.workspace.onChanged(() => {
      mentionCache.current = null;
    });
  }, []);

  const mentionActive = mention !== null;

  // Load (and cache) the project paths the first time a mention opens.
  useEffect(() => {
    if (!mentionActive) return;
    const root = rootPath ?? "";
    if (mentionCache.current?.root === root) {
      setMentionPaths(mentionCache.current.paths);
      return;
    }
    let cancelled = false;
    window.guanzhao.workspace
      .listPaths(20000)
      .then((paths) => {
        if (cancelled) return;
        mentionCache.current = { root, paths };
        setMentionPaths(paths);
      })
      .catch(() => {
        if (cancelled) return;
        mentionCache.current = { root, paths: [] };
        setMentionPaths([]);
      });
    return () => {
      cancelled = true;
    };
  }, [mentionActive, rootPath]);

  const mentionOptions = useMemo(
    () => (mention && mentionPaths ? filterMentionPaths(mentionPaths, mention.query) : []),
    [mention, mentionPaths],
  );

  // A new query starts the highlight over at the first suggestion.
  useEffect(() => {
    setMentionIndex(0);
  }, [mention?.query]);

  useEffect(() => {
    if (!mentionIndex) return;
    const active = mentionMenuRef.current?.querySelector<HTMLElement>(
      `[data-mention-index="${mentionIndex}"]`,
    );
    active?.scrollIntoView({ block: "nearest" });
  }, [mentionIndex, mentionOptions]);

  /** Re-derives the mention token from the current text/caret (null closes the menu). */
  const syncMention = (value: string, caret: number | null) => {
    setMention(caret == null ? null : activeMention(value, caret));
  };

  const acceptMention = (path: string) => {
    const el = inputRef.current;
    if (!mention || !el) return;
    const caret = el.selectionStart ?? el.value.length;
    const next = applyMention(el.value, mention, caret, path);
    setInput(next.value);
    setMention(null);
    setMentionIndex(0);
    requestAnimationFrame(() => {
      const node = inputRef.current;
      if (!node) return;
      node.focus();
      node.setSelectionRange(next.caret, next.caret);
      // Directories keep the picker open so "src/" can be narrowed further.
      if (path.endsWith("/")) setMention(activeMention(node.value, next.caret));
    });
  };

  useEffect(() => {
    if (messages.length === 0) setFollowUp(null);
  }, [messages.length]);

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
            scopeJson: m.scopeJson,
            timestamp: m.createdAt,
          })),
        },
      });
    }
  };

  const deleteSession = async (session: SessionMeta) => {
    try {
      await window.guanzhao.chat.deleteSession(session.id);
      setHistory((previous) => previous.filter((item) => item.id !== session.id));
      setPendingDelete(null);
      if (viewing?.session.id === session.id) setViewing(null);
      useApp.getState().forgetSession(session.id);
    } catch (err) {
      useApp.getState().reportNotice(`删除会话失败：${(err as Error).message}`);
      setPendingDelete(null);
    }
  };

  const submit = () => {
    const typed = input.trim();
    if (!typed || streaming) return;
    const question =
      followUp && followUp.content.trim()
        ? `针对你上面的回答（「${excerpt(followUp.content)}」），${typed}`
        : typed;
    setInput("");
    setFollowUp(null);
    setMention(null);
    pinnedRef.current = true;
    setShowJump(false);
    void ask(question);
    requestAnimationFrame(() => scrollToBottom(true));
  };

  const startFollowUp = (index: number, content: string) => {
    setFollowUp({ index, content });
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  /** Follow up on a historical answer by resuming that session into the live conversation. */
  const followUpFromReplay = (index: number, content: string) => {
    if (!viewing) return;
    const live = messagesFromReplay(viewing.replay);
    resumeSession(viewing.session.id, live);
    setFollowUp({ index: live.length - 1, content });
    setViewing(null);
    setHistoryOpen(false);
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  /** Save a historical answer as a note, reusing the question and code anchor before it. */
  const saveReplayNote = (index: number, answer: string) => {
    if (!viewing) return;
    let question: string | undefined;
    let anchor: ChatMessage["anchor"];
    for (let i = index - 1; i >= 0; i--) {
      const message = viewing.replay.messages[i];
      if (message.role === "user" && message.content.trim()) {
        question = message.content;
        const scope = anchorFromScopeJson(message.scopeJson);
        anchor = scope
          ? {
              path: scope.path,
              startLine: scope.startLine,
              endLine: scope.endLine ?? scope.startLine,
            }
          : undefined;
        break;
      }
    }
    beginNoteFromQa({ question, answer, anchor });
  };

  const useSuggestion = (text: string) => {
    setInput(text);
    inputRef.current?.focus();
  };

  return (
    <div className="panel chat-panel">
      <div className="panel-title">
        提问
        <button
          className="ghost"
          onClick={() => {
            setFollowUp(null);
            newConversation();
          }}
          disabled={streaming}
          title="清空当前对话上下文"
        >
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
              <div
                key={s.id}
                className={pendingDelete === s.id ? "history-row confirming" : "history-row"}
                onClick={() => void openSession(s)}
              >
                <span className="history-title">{s.title}</span>
                <span
                  className="history-time"
                  title={new Date(s.createdAt).toLocaleString()}
                >
                  {formatSessionTime(s.createdAt)}
                </span>
                {pendingDelete === s.id ? (
                  <>
                    <button
                      type="button"
                      className="history-confirm"
                      onClick={(event) => {
                        event.stopPropagation();
                        void deleteSession(s);
                      }}
                    >
                      删除
                    </button>
                    <button
                      type="button"
                      className="history-cancel"
                      onClick={(event) => {
                        event.stopPropagation();
                        setPendingDelete(null);
                      }}
                    >
                      取消
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="history-delete"
                    title="删除该会话"
                    aria-label={`删除会话「${s.title}」`}
                    onClick={(event) => {
                      event.stopPropagation();
                      setPendingDelete(s.id);
                    }}
                  >
                    <svg viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
                      <path d="M3 4.2h8M5.6 4.2V3h2.8v1.2M4.2 4.2l.5 6.3h4.6l.5-6.3" />
                    </svg>
                  </button>
                )}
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
                  resumeSession(viewing.session.id, messagesFromReplay(viewing.replay));
                  setFollowUp(null);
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
              viewing.replay.messages.map((m, i) => (
                <ReplayMessageView
                  key={m.id}
                  m={m}
                  onFollowUp={
                    m.role === "assistant" && m.content.trim() && !viewing.replay.fromIndex
                      ? () => followUpFromReplay(i, m.content)
                      : undefined
                  }
                  onSaveNote={
                    m.role === "assistant" && m.content.trim()
                      ? () => saveReplayNote(i, m.content)
                      : undefined
                  }
                />
              ))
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
            onFollowUp={
              m.role === "assistant" && m.content.trim() && !streaming
                ? () => startFollowUp(i, m.content)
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
          {followUp && (
            <div className="composer-context">
              <span className="composer-context-label">追问这条回答</span>
              <span className="composer-context-quote">{excerpt(followUp.content)}</span>
              <button
                type="button"
                className="composer-context-close"
                title="取消追问"
                aria-label="取消追问"
                onClick={() => setFollowUp(null)}
              >
                ×
              </button>
            </div>
          )}
          {pendingScope === "auto" && selectedScope && (
            <div className="composer-auto-scope" role="status">
              <span className="composer-auto-label">
                {`已选 ${baseName(selectedScope.path)}:L${selectedScope.startLine + 1}-L${selectedScope.endLine + 1}`}
              </span>
              {selectedScope.selectedText && (
                <code className="composer-auto-snippet">{excerpt(selectedScope.selectedText, 70)}</code>
              )}
            </div>
          )}
          <textarea
            ref={inputRef}
            rows={2}
            placeholder={inputPlaceholder}
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              syncMention(e.target.value, e.target.selectionStart);
            }}
            onSelect={(e) => syncMention(e.currentTarget.value, e.currentTarget.selectionStart)}
            onBlur={() => setMention(null)}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={() => {
              composing.current = false;
            }}
            onKeyDown={(e) => {
              // Enter that confirms an IME candidate (e.g. Chinese input) must not send;
              // wait for composition to end and press again.
              if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (mention && e.key === "Escape") {
                e.preventDefault();
                setMention(null);
                return;
              }
              if (mention && mentionOptions.length > 0) {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  const delta = e.key === "ArrowDown" ? 1 : -1;
                  setMentionIndex(
                    (i) => (i + delta + mentionOptions.length) % mentionOptions.length,
                  );
                  return;
                }
                if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
                  e.preventDefault();
                  acceptMention(mentionOptions[Math.min(mentionIndex, mentionOptions.length - 1)]);
                  return;
                }
              }
              if (e.key !== "Enter" || e.shiftKey) return;
              e.preventDefault();
              submit();
            }}
          />
          {mention && mentionOptions.length > 0 && (
            <div className="mention-menu" ref={mentionMenuRef} role="listbox" aria-label="项目文件">
              {mentionOptions.map((path, i) => (
                <button
                  key={path}
                  type="button"
                  role="option"
                  aria-selected={i === mentionIndex}
                  tabIndex={-1}
                  data-mention-index={i}
                  className={i === mentionIndex ? "mention-item active" : "mention-item"}
                  onMouseEnter={() => setMentionIndex(i)}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    acceptMention(path);
                  }}
                >
                  <span className="mention-kind" aria-hidden="true">
                    {path.endsWith("/") ? "▸" : "·"}
                  </span>
                  <span className="mention-path">{path}</span>
                </button>
              ))}
            </div>
          )}
          <div className="composer-bar">
            <select
              className="scope-select composer-scope"
              value={pendingScope}
              onChange={(e) => setPendingScope(e.target.value as "auto" | "file" | "project")}
              title="提问作用域"
              aria-label="提问作用域"
            >
              <option value="auto">自动（选区/函数）</option>
              <option value="file">当前文件</option>
              <option value="project">整个项目</option>
            </select>
            <span className="composer-hint">
              {streaming
                ? "回答生成中，可随时停止"
                : "Enter 发送 · Shift+Enter 换行 · @ 引用项目文件"}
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
