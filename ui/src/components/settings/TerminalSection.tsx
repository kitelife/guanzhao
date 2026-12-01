/**
 * Integrated terminal settings: shell, font, cursor, scrollback and clipboard behavior.
 * Font and copy-on-select apply to running terminals; shell, scrollback and cursor apply
 * when a terminal starts (restarting the active one applies them immediately).
 */
import { useEffect, useState } from "react";
import { Field, SectionHead } from "./primitives";
import { listSystemFonts } from "../../lib/system-fonts";
import { detectTerminalFont, type TerminalFontStatus } from "../../lib/terminal";
import { useApp } from "../../stores/app";
import type { TerminalConfig } from "@guanzhao/protocol";

const MIN_FONT_SIZE = 9;
const MAX_FONT_SIZE = 32;
const MIN_SCROLLBACK = 1;
const MAX_SCROLLBACK = 100;

const EMPTY: TerminalConfig = {
  shell: "",
  fontFamily: "",
  fontSize: 13,
  cursor: "block",
  scrollbackMb: 10,
  copyOnSelect: false,
  shellIntegration: false,
};

const CURSORS: { id: string; label: string }[] = [
  { id: "block", label: "方块" },
  { id: "bar", label: "竖线" },
  { id: "underline", label: "下划线" },
];

export function TerminalSection() {
  const [saved, setSaved] = useState<TerminalConfig | null>(null);
  const [draft, setDraft] = useState<TerminalConfig>(EMPTY);
  const [fonts, setFonts] = useState<string[]>([]);
  const [fontStatus, setFontStatus] = useState<TerminalFontStatus | null>(null);
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [restarting, setRestarting] = useState(false);

  const apply = (value: TerminalConfig) => {
    setSaved(value);
    setDraft(value);
  };

  useEffect(() => {
    void window.guanzhao.settings.terminalConfig().then(apply).catch(() => undefined);
    void listSystemFonts().then(setFonts).catch(() => undefined);
  }, []);

  const update = <K extends keyof TerminalConfig>(key: K, value: TerminalConfig[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));

  useEffect(() => {
    const family = draft.fontFamily.trim();
    if (!family) {
      setFontStatus({ available: true, monospace: true });
      return;
    }
    let alive = true;
    setFontStatus(null);
    const timer = window.setTimeout(() => {
      void detectTerminalFont(family).then((status) => {
        if (alive) setFontStatus(status);
      });
    }, 120);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [draft.fontFamily]);

  const save = async () => {
    setSaving(true);
    setMessage("");
    try {
      const value = await window.guanzhao.settings.saveTerminalConfig({
        shell: draft.shell.trim(),
        fontFamily: draft.fontFamily.trim(),
        fontSize: Number(draft.fontSize) || EMPTY.fontSize,
        cursor: draft.cursor,
        scrollbackMb: Number(draft.scrollbackMb) || EMPTY.scrollbackMb,
        copyOnSelect: draft.copyOnSelect,
        shellIntegration: draft.shellIntegration,
      });
      apply(value);
      useApp.getState().setTerminalConfig(value);
      setMessage("已保存；显示相关设置立即生效");
    } catch (err) {
      setMessage(`保存失败：${(err as Error).message}`);
    } finally {
      setSaving(false);
    }
  };

  const restart = async () => {
    setRestarting(true);
    setMessage("");
    try {
      const status = await window.guanzhao.terminal.restart();
      setMessage(status.running ? "终端已重启" : "终端已退出");
    } catch (err) {
      setMessage(`重启失败：${(err as Error).message}`);
    } finally {
      setRestarting(false);
    }
  };

  const reset = () => {
    setDraft(saved ?? EMPTY);
    setMessage("");
  };

  return (
    <section className="settings-section">
      <SectionHead
        title="终端"
        desc="每个项目一个独立终端，打开时从项目根目录启动；面板默认收起，可从标题栏或「视图 → 终端」打开。"
      />

      <Field id="settings-terminal-shell" label="Shell" help="留空使用系统默认登录 Shell">
        <input
          id="settings-terminal-shell"
          className="settings-input mono"
          value={draft.shell}
          onChange={(e) => update("shell", e.target.value)}
          placeholder="/bin/zsh"
        />
      </Field>

      <Field
        id="settings-terminal-font"
        label="字体"
        help="留空使用默认等宽字体；不可用或非等宽字体会回退到默认等宽字体"
      >
        <input
          id="settings-terminal-font"
          className="settings-input mono"
          list="settings-terminal-fonts"
          value={draft.fontFamily}
          onChange={(e) => update("fontFamily", e.target.value)}
          placeholder="JetBrains Mono, Menlo, monospace"
        />
        <datalist id="settings-terminal-fonts">
          {fonts.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
        {fontStatus && !fontStatus.available && (
          <p className="settings-message">
            当前终端环境无法使用该字体，已回退到默认等宽字体。
          </p>
        )}
        {fontStatus && fontStatus.available && !fontStatus.monospace && (
          <p className="settings-message">
            该字体不是等宽字体，已回退到默认等宽字体。
          </p>
        )}
      </Field>

      <Field
        id="settings-terminal-font-size"
        label="字号"
        help={`${MIN_FONT_SIZE}–${MAX_FONT_SIZE}px`}
      >
        <input
          id="settings-terminal-font-size"
          className="settings-input narrow"
          type="number"
          min={MIN_FONT_SIZE}
          max={MAX_FONT_SIZE}
          step={1}
          value={draft.fontSize || ""}
          placeholder={String(EMPTY.fontSize)}
          onChange={(e) => update("fontSize", e.target.value === "" ? 0 : Number(e.target.value))}
        />
        <span className="settings-unit">px</span>
      </Field>

      <Field label="光标" help="程序可以覆盖该形状">
        <div className="segmented" role="group" aria-label="光标形状">
          {CURSORS.map((cursor) => (
            <button
              key={cursor.id}
              type="button"
              className={draft.cursor === cursor.id ? "active" : undefined}
              aria-pressed={draft.cursor === cursor.id}
              onClick={() => update("cursor", cursor.id)}
            >
              {cursor.label}
            </button>
          ))}
        </div>
      </Field>

      <Field
        id="settings-terminal-scrollback"
        label="回滚缓冲"
        help={`${MIN_SCROLLBACK}–${MAX_SCROLLBACK} MB`}
      >
        <input
          id="settings-terminal-scrollback"
          className="settings-input narrow"
          type="number"
          min={MIN_SCROLLBACK}
          max={MAX_SCROLLBACK}
          step={1}
          value={draft.scrollbackMb || ""}
          placeholder={String(EMPTY.scrollbackMb)}
          onChange={(e) =>
            update("scrollbackMb", e.target.value === "" ? 0 : Number(e.target.value))
          }
        />
        <span className="settings-unit">MB</span>
      </Field>

      <Field label="剪贴板" help="与 Ghostty 的 copy-on-select 相同">
        <label className="settings-switch">
          <input
            type="checkbox"
            checked={draft.copyOnSelect}
            onChange={(e) => update("copyOnSelect", e.target.checked)}
          />
          <span className="switch" aria-hidden="true" />
          <span>选中即复制</span>
        </label>
      </Field>

      <Field label="Shell 集成" help="标记 zsh 提示符，调整窗口大小时不残留旧提示符">
        <label className="settings-switch">
          <input
            type="checkbox"
            checked={draft.shellIntegration}
            onChange={(e) => update("shellIntegration", e.target.checked)}
          />
          <span className="switch" aria-hidden="true" />
          <span>启用 zsh 提示符标记</span>
        </label>
      </Field>

      <div className="settings-actions-row">
        <button
          type="button"
          className="settings-action primary"
          disabled={saving}
          onClick={() => void save()}
        >
          {saving ? "保存中…" : "保存终端配置"}
        </button>
        <button type="button" className="settings-action" disabled={saving} onClick={reset}>
          撤销修改
        </button>
        <button
          type="button"
          className="settings-action"
          disabled={restarting}
          onClick={() => void restart()}
          title="重新启动当前项目的终端，以应用 Shell、回滚缓冲与光标设置"
        >
          {restarting ? "重启中…" : "重启当前终端"}
        </button>
      </div>
      {message && <p className="settings-message">{message}</p>}
      <p className="settings-help">
        字体、字号、光标与「选中即复制」对正在运行的终端立即生效；
        回滚缓冲、Shell 与 Shell 集成在终端启动时生效，可通过「重启当前终端」应用。终端跟随应用主题。
      </p>
    </section>
  );
}
