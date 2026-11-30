/**
 * A single chat message: user bubble / AI answer card / generation activity indicator.
 *
 * Generation must be "observable": how long the wait is, what it is doing, and whether it
 * is stuck should all be clear without reading logs. So while streaming, an activity strip
 * is always driven by time references (startedAt/lastEventAt), rather than just a
 * "generating" button.
 */
import { useEffect, useState } from "react";
import { renderWithRefs } from "../../markdown/render";
import { useApp } from "../../stores/app";
import type { ChatMessage, ChatToolRun } from "../../stores/app";

const TOOL_LABELS: Record<string, string> = {
  search_code: "检索代码",
  get_symbols: "读取符号",
  read_scope: "精读代码",
  project_info: "查看项目索引",
};

/** No event for longer than this counts as "slow"; beyond STUCK_MS as "possibly stuck" */
const SLOW_MS = 12_000;
const STUCK_MS = 30_000;
const TICK_MS = 400;

function toolLabel(name: string): string {
  return TOOL_LABELS[name] ?? name;
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), TICK_MS);
    return () => window.clearInterval(id);
  }, [active]);
  return now;
}

function fmtDuration(ms: number): string {
  const seconds = Math.max(0, ms) / 1000;
  return seconds < 10 ? `${seconds.toFixed(1)}s` : `${Math.round(seconds)}s`;
}

function baseName(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx >= 0 ? path.slice(idx + 1) : path;
}

function scopeTitle(message: ChatMessage): string | null {
  if (message.role === "user" && message.anchor) {
    const { path, startLine, endLine } = message.anchor;
    return `${path}:L${startLine + 1}-L${endLine + 1}`;
  }
  return null;
}

function ToolTimeline({ runs, now }: { runs: ChatToolRun[]; now: number }) {
  if (runs.length === 0) return null;
  return (
    <div className="tool-timeline">
      {runs.map((run, index) => (
        <div key={`${run.name}-${index}`} className={`tool-row is-${run.state}`}>
          <span className="tool-dot" aria-hidden="true" />
          <span className="tool-name">{run.name}</span>
          <span className="tool-desc">{toolLabel(run.name)}</span>
          <span className="tool-time">{fmtDuration((run.endedAt ?? now) - run.startedAt)}</span>
        </div>
      ))}
    </div>
  );
}

function ActivityStrip({ message, now }: { message: ChatMessage; now: number }) {
  const startedAt = message.startedAt ?? now;
  const lastEventAt = message.lastEventAt ?? startedAt;
  const elapsed = now - startedAt;
  const idle = now - lastEventAt;
  const running = message.toolRuns?.find((run) => run.state === "running");
  const hasText = message.content.trim().length > 0;
  const phase = running
    ? `${toolLabel(running.name)}中`
    : hasText
      ? "正在生成回答"
      : message.thinking
        ? "正在思考"
        : "正在等待模型";
  const detail = running
    ? `工具调用 ${running.name}`
    : hasText
      ? `已输出 ${message.content.trim().length} 字`
      : message.thinking
        ? `已思考 ${message.thinking.trim().length} 字`
        : "模型正在处理，请稍候";
  const stallClass = idle > STUCK_MS ? " is-stuck" : idle > SLOW_MS ? " is-slow" : "";
  const stallText =
    idle > STUCK_MS
      ? `已 ${Math.round(idle / 1000)}s 没有新内容，可能已卡住，可停止后重试`
      : idle > SLOW_MS
        ? `响应较慢，仍在等待…（${Math.round(idle / 1000)}s）`
        : detail;

  return (
    <div className={`activity${stallClass}`} role="status" aria-live="polite">
      <div className="activity-head">
        <span className="activity-spinner" aria-hidden="true" />
        <span className="activity-label">{phase}</span>
        <span className="activity-time">{fmtDuration(elapsed)}</span>
      </div>
      <div className="activity-sub">{stallText}</div>
      {!hasText && (
        <div className="skeleton" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
      )}
      <span className="activity-sweep" aria-hidden="true" />
    </div>
  );
}

export function ChatMessageView({
  message,
  streaming,
  onSaveNote,
  onFollowUp,
}: {
  message: ChatMessage;
  /** True only for the last assistant message while it is generating */
  streaming: boolean;
  onSaveNote?: () => void;
  /** Focus the composer to ask a follow-up about this answer (same session context) */
  onFollowUp?: () => void;
}) {
  const now = useNow(streaming);
  const [copied, setCopied] = useState(false);
  /**
   * Thinking streams expanded so the user sees progress, then folds away by itself as soon as
   * the answer starts. Remounting the <details> on that phase change resets it to collapsed
   * without taking over the native toggle, so expanding it manually still works afterwards.
   */
  const thinkingLive = streaming && message.content.trim().length === 0;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message.content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* Fail silently when the clipboard is unavailable; don't interrupt reading */
    }
  };

  if (message.role === "user") {
    const anchor = message.anchor;
    const scope = scopeTitle(message);
    return (
      <div className="msg msg-user">
        <div className="msg-main">
          <div className="msg-header">
            {anchor && scope && (
              <button
                type="button"
                className="msg-scope"
                title={`打开 ${scope}`}
                onClick={() =>
                  void useApp
                    .getState()
                    .openFileAt(anchor.path, anchor.startLine, anchor.endLine)
                }
              >
                <span className="msg-scope-file">{baseName(anchor.path)}</span>
                <span className="msg-scope-range">
                  {`:L${anchor.startLine + 1}-L${anchor.endLine + 1}`}
                </span>
              </button>
            )}
            <span className="msg-who">你</span>
          </div>
          <div className="msg-bubble">
            <div className="msg-body">{message.content}</div>
          </div>
        </div>
      </div>
    );
  }

  const status = message.error
    ? { className: "is-error", text: "出错" }
    : message.aborted
      ? { className: "is-warn", text: "已停止" }
      : streaming
        ? { className: "is-live", text: "生成中" }
        : null;
  const finishedMeta =
    !streaming && !status && message.content.trim()
      ? `${message.durationMs ? `用时 ${fmtDuration(message.durationMs)} · ` : ""}${message.content.trim().length} 字`
      : null;
  const hasBubbleContent =
    message.content.trim().length > 0 ||
    Boolean(message.thinking) ||
    (message.toolRuns?.length ?? 0) > 0;

  return (
    <div className="msg msg-assistant">
      <div className="msg-avatar" aria-hidden="true">
        AI
      </div>
      <div className="msg-main">
        <div className="msg-header">
          <span className="msg-who">AI</span>
          {status && <span className={`msg-status ${status.className}`}>{status.text}</span>}
          {finishedMeta && <span className="msg-meta">{finishedMeta}</span>}
        </div>
        {streaming && <ActivityStrip message={message} now={now} />}
        {(!streaming || hasBubbleContent) && (
          <div className={message.error ? "msg-bubble is-error" : "msg-bubble"}>
            {message.toolRuns && message.toolRuns.length > 0 && (
              <ToolTimeline runs={message.toolRuns} now={now} />
            )}
            {message.thinking && (
              <details
                key={thinkingLive ? "live" : "collapsed"}
                className="msg-thinking"
                open={thinkingLive}
              >
                <summary>
                  思考过程
                  {streaming ? " · 实时" : ""}
                  <span className="thinking-size">{message.thinking.trim().length} 字</span>
                </summary>
                <pre>{message.thinking}</pre>
              </details>
            )}
            <div className={streaming ? "msg-body is-streaming" : "msg-body"}>
              {renderWithRefs(message.content)}
            </div>
            {!streaming && message.content.trim() && (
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
        )}
      </div>
    </div>
  );
}
