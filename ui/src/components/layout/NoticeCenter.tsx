import { useEffect, useRef, useState } from "react";
import { useApp, type AppNotice } from "../../stores/app";

const MAX_TOASTS = 3;
const TOAST_TTL_MS = 6000;

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function formatClock(timestamp: number): string {
  const date = new Date(timestamp);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function levelTitle(level: AppNotice["level"]): string {
  switch (level) {
    case "error":
      return "异常";
    case "warn":
      return "警告";
    default:
      return "提示";
  }
}

/** Title-bar entry point: only rendered while there is at least one recent notice. */
export function NoticeBell() {
  const notices = useApp((s) => s.notices);
  const clearNotices = useApp((s) => s.clearNotices);
  const dismissNotice = useApp((s) => s.dismissNotice);
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  useEffect(() => {
    if (notices.length === 0) setOpen(false);
  }, [notices.length]);

  if (notices.length === 0) return null;

  return (
    <div className="notice-bell" ref={wrapRef}>
      <button
        type="button"
        className="notice-trigger"
        title={`异常与通知（${notices.length}）`}
        aria-label={`异常与通知（${notices.length}）`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
          <path d="M12 9v4" />
          <path d="M12 17h.01" />
        </svg>
        <span className="notice-count">{notices.length > 99 ? "99+" : notices.length}</span>
      </button>
      {open && (
        <div className="notice-popover" role="dialog" aria-label="异常与通知">
          <div className="notice-popover-head">
            <span>异常与通知</span>
            <button type="button" className="ghost notice-clear" onClick={clearNotices}>
              全部清除
            </button>
          </div>
          <ul className="notice-list">
            {notices.map((notice) => (
              <li key={notice.id} className={`notice-row level-${notice.level}`}>
                <span className="notice-dot" aria-hidden="true" />
                <div className="notice-body">
                  <div className="notice-message">
                    {notice.message}
                    {notice.count > 1 && <span className="notice-repeat">×{notice.count}</span>}
                  </div>
                  <div className="notice-meta">
                    {levelTitle(notice.level)} · {formatClock(notice.at)}
                  </div>
                </div>
                <button
                  type="button"
                  className="notice-dismiss"
                  title="移除这条通知"
                  aria-label="移除这条通知"
                  onClick={() => dismissNotice(notice.id)}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Transient bubbles for the latest notices; the full history stays in the title-bar list. */
export function NoticeToasts() {
  const notices = useApp((s) => s.notices);
  const [visible, setVisible] = useState<AppNotice[]>([]);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  const latest = notices[0] ?? null;

  useEffect(() => {
    if (!latest) return;
    setVisible((previous) => [latest, ...previous.filter((n) => n.id !== latest.id)].slice(0, MAX_TOASTS));
  }, [latest]);

  useEffect(() => {
    const ids = new Set(notices.map((n) => n.id));
    setVisible((previous) => {
      const next = previous.filter((n) => ids.has(n.id));
      return next.length === previous.length ? previous : next;
    });
  }, [notices]);

  useEffect(() => {
    const shown = new Set(visible.map((n) => n.id));
    for (const [id, timer] of timers.current) {
      if (shown.has(id)) continue;
      clearTimeout(timer);
      timers.current.delete(id);
    }
    for (const notice of visible) {
      if (timers.current.has(notice.id)) continue;
      timers.current.set(
        notice.id,
        setTimeout(() => {
          timers.current.delete(notice.id);
          setVisible((previous) => previous.filter((n) => n.id !== notice.id));
        }, TOAST_TTL_MS),
      );
    }
  }, [visible]);

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
    };
  }, []);

  if (visible.length === 0) return null;

  return (
    <div className="notice-toasts" aria-live="polite">
      {visible.map((notice) => (
        <div key={notice.id} className={`notice-toast level-${notice.level}`}>
          <span className="notice-toast-icon" aria-hidden="true">
            !
          </span>
          <div className="notice-toast-message">{notice.message}</div>
          <button
            type="button"
            className="notice-dismiss"
            title="关闭"
            aria-label="关闭提示"
            onClick={() => setVisible((previous) => previous.filter((n) => n.id !== notice.id))}
          >
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
