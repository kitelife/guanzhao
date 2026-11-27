import { useEffect, useState } from "react";
import { useApp } from "../../stores/app";
import {
  bindingFromEvent,
  formatShortcut,
  sameBinding,
  SHORTCUT_ACTIONS,
  type ShortcutAction,
  type ShortcutBinding,
} from "../../lib/shortcuts";
import { SectionHead } from "./primitives";

export function ShortcutSettings() {
  const shortcuts = useApp((s) => s.shortcuts);
  const setShortcut = useApp((s) => s.setShortcut);
  const resetShortcuts = useApp((s) => s.resetShortcuts);
  const [recording, setRecording] = useState<ShortcutAction | null>(null);
  const [message, setMessage] = useState("");

  const applyBinding = (action: ShortcutAction, value: ShortcutBinding): boolean => {
    const conflict = SHORTCUT_ACTIONS.find(
      (item) => item.id !== action && sameBinding(shortcuts[item.id], value),
    );
    if (conflict) {
      setMessage(`该组合已被「${conflict.label}」占用，请换一个`);
      return false;
    }
    setShortcut(action, value);
    setMessage("");
    return true;
  };

  useEffect(() => {
    if (!recording) return;
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        setRecording(null);
        setMessage("");
        return;
      }
      const value = bindingFromEvent(event);
      if (!value) {
        setMessage("请按下包含 ⌘、⌃ 或 ⌥ 的组合键");
        return;
      }
      applyBinding(recording, value);
      setRecording(null);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording, shortcuts]);

  return (
    <section className="settings-section">
      <SectionHead
        title="快捷键"
        desc="点击某个组合键后按下新的快捷键；必须包含 ⌘、⌃ 或 ⌥。按 Esc 取消录制。"
      />

      <div className="shortcut-list">
        {SHORTCUT_ACTIONS.map((action) => {
          const active = recording === action.id;
          return (
            <div className="shortcut-row" key={action.id}>
              <div className="shortcut-info">
                <span className="shortcut-label">{action.label}</span>
                <span className="shortcut-desc">{action.description}</span>
              </div>
              <div className="shortcut-controls">
                <button
                  type="button"
                  className={active ? "shortcut-key recording" : "shortcut-key"}
                  aria-label={`设置「${action.label}」快捷键`}
                  onClick={() => {
                    setMessage("");
                    setRecording(active ? null : action.id);
                  }}
                >
                  {active ? "按下组合键…" : <kbd>{formatShortcut(shortcuts[action.id])}</kbd>}
                </button>
                <button
                  type="button"
                  className="settings-action subtle shortcut-reset"
                  onClick={() => {
                    setRecording(null);
                    applyBinding(action.id, { ...action.defaultValue });
                  }}
                >
                  恢复默认
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {message && (
        <p className="settings-help shortcut-message" role="status">
          {message}
        </p>
      )}

      <div className="settings-actions-row">
        <button
          type="button"
          className="settings-action"
          onClick={() => {
            setRecording(null);
            resetShortcuts();
            setMessage("已恢复默认快捷键");
          }}
        >
          全部恢复默认
        </button>
      </div>
      <p className="settings-help">
        默认：⌘W 关闭当前标签页，⇧⌘W 关闭所有标签页，⌘, 打开设置。修改后立即生效。
      </p>
    </section>
  );
}
