/**
 * Integrated terminal pane: the bottom of the workbench, left of the chat
 * column. xterm.js renders the active project's terminal; the mygo terminal
 * plugin runs the shell and Mirror sends its VT frames here.
 */
import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import { useApp } from "../../stores/app";
import {
  base64ToBytes,
  ensureTerminalFont,
  normalizeTerminalConfig,
  resolveTerminalFontFamily,
  xtermCursorStyle,
  xtermScrollback,
  xtermTheme,
} from "../../lib/terminal";
import type { TerminalConfig } from "@guanzhao/protocol";
import type { Theme } from "../../lib/theme";

const MIN_HEIGHT = 120;
const MAX_HEIGHT = 1000;

const restartIcon = (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M13.5 8a5.5 5.5 0 1 1-1.7-3.97" />
    <path d="M13.5 2.5V6H10" />
  </svg>
);

const closeIcon = (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
    <path d="M4 4l8 8M12 4l-8 8" />
  </svg>
);

interface Instance {
  root: string;
  host: HTMLDivElement;
  term: Terminal;
  fit: FitAddon;
}

export function TerminalDock() {
  const open = useApp((s) => s.terminal.open);
  const rootPath = useApp((s) => s.rootPath);
  const running = useApp((s) => s.terminal.running);
  const panelHeight = useApp((s) => s.terminal.panelHeight);
  const theme = useApp((s) => s.theme);
  const config = useApp((s) => s.terminalConfig);
  const projects = useApp((s) => s.projects);

  const hostsRef = useRef<HTMLDivElement>(null);
  const instancesRef = useRef(new Map<string, Instance>());
  const activeRef = useRef<string | null>(null);
  const openRef = useRef(false);
  const rafRef = useRef(0);
  const configRef = useRef<TerminalConfig>(normalizeTerminalConfig(config));
  const themeRef = useRef<Theme>(theme);
  const prevOpenRef = useRef(open);

  const isActive = (root: string) => activeRef.current === root;

  const showInstance = (root: string) => {
    for (const instance of instancesRef.current.values()) {
      instance.host.classList.toggle("active", instance.root === root);
    }
  };

  const disposeInstance = (instance: Instance) => {
    instance.term.dispose();
    instance.host.remove();
  };

  const createInstance = (root: string): Instance => {
    const cfg = configRef.current;
    const term = new Terminal({
      allowProposedApi: true,
      cursorBlink: true,
      cursorStyle: xtermCursorStyle(cfg.cursor),
      fontFamily: resolveTerminalFontFamily(cfg.fontFamily),
      fontSize: cfg.fontSize,
      letterSpacing: 0,
      theme: xtermTheme(themeRef.current),
      scrollback: xtermScrollback(cfg.scrollbackMb),
      macOptionIsMeta: false,
      rightClickSelectsWord: false,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new Unicode11Addon());
    term.loadAddon(new WebLinksAddon());
    term.unicode.activeVersion = "11";

    const host = document.createElement("div");
    host.className = "terminal-host";
    hostsRef.current?.appendChild(host);
    term.open(host);

    const instance: Instance = { root, host, term, fit };
    instancesRef.current.set(root, instance);

    term.onData((data) => {
      if (isActive(root)) void window.guanzhao.terminal.send(root, data).catch(() => undefined);
    });
    term.onResize(({ cols, rows }) => {
      if (isActive(root)) {
        void window.guanzhao.terminal.resize(root, cols, rows).catch(() => undefined);
      }
    });
    host.addEventListener("pointerup", () => {
      if (configRef.current.copyOnSelect && isActive(root) && term.hasSelection()) {
        void navigator.clipboard?.writeText(term.getSelection()).catch(() => undefined);
      }
    });
    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== "keydown" || !(event.metaKey || event.ctrlKey)) return true;
      if (event.key.toLowerCase() === "c" && term.hasSelection()) {
        void navigator.clipboard?.writeText(term.getSelection()).catch(() => undefined);
        return false;
      }
      return true;
    });

    void window.guanzhao.terminal.reset(root).catch(() => undefined);
    return instance;
  };

  const startLoop = () => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    const tick = () => {
      const root = activeRef.current;
      if (!openRef.current || !root) return;
      const instance = instancesRef.current.get(root);
      if (!instance) return;
      window.guanzhao.terminal
        .read(root)
        .then((frame) => {
          if (!openRef.current || activeRef.current !== root) return;
          if (instancesRef.current.get(root) !== instance) return;
          if (frame.reset) instance.term.reset();
          if (frame.data) instance.term.write(base64ToBytes(frame.data));
          const state = useApp.getState();
          if (state.terminal.running !== frame.running) {
            state.setTerminalStatus({ ...state.terminal, running: frame.running });
          }
          rafRef.current = requestAnimationFrame(tick);
        })
        .catch(() => {
          if (openRef.current && activeRef.current === root) {
            rafRef.current = requestAnimationFrame(tick);
          }
        });
    };
    rafRef.current = requestAnimationFrame(tick);
  };

  useEffect(() => {
    const previous = activeRef.current;
    openRef.current = open;
    const active = open ? rootPath : null;
    activeRef.current = active;
    const opening = open && !prevOpenRef.current;
    prevOpenRef.current = open;
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    if (!active) {
      if (previous) instancesRef.current.get(previous)?.term.blur();
      return;
    }

    let cancelled = false;
    let frame = 0;
    const start = async () => {
      // Measure xterm's cells only after the configured font is available;
      // measuring a fallback font lays narrow glyphs in wide cells.
      const family = configRef.current.fontFamily.trim();
      if (family) {
        await ensureTerminalFont(family);
      }
      if (cancelled || !isActive(active)) return;
      const instance = instancesRef.current.get(active) ?? createInstance(active);
      showInstance(active);
      frame = requestAnimationFrame(() => {
        if (!isActive(active)) return;
        try {
          instance.fit.fit();
        } catch {
          /* the host is not laid out yet */
        }
        if (opening) instance.term.focus();
        void window.guanzhao.terminal
          .resize(active, instance.term.cols, instance.term.rows)
          .catch(() => undefined)
          .finally(startLoop);
      });
    };
    void start();
    return () => {
      cancelled = true;
      if (frame) cancelAnimationFrame(frame);
    };
  }, [open, rootPath]);

  useEffect(() => {
    const container = hostsRef.current;
    if (!container) return;
    const observer = new ResizeObserver(() => {
      const root = activeRef.current;
      if (!openRef.current || !root) return;
      const instance = instancesRef.current.get(root);
      if (!instance) return;
      if (instance.host.clientWidth <= 0 || instance.host.clientHeight <= 0) return;
      try {
        instance.fit.fit();
      } catch {
        /* the host is not laid out yet */
      }
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    themeRef.current = theme;
    for (const instance of instancesRef.current.values()) {
      instance.term.options.theme = xtermTheme(theme);
      if (instance.host.clientWidth <= 0 || instance.host.clientHeight <= 0) continue;
      try {
        instance.fit.fit();
      } catch {
        /* the host is not laid out */
      }
    }
  }, [theme]);

  useEffect(() => {
    const next = normalizeTerminalConfig(config);
    configRef.current = next;
    let cancelled = false;
    const apply = () => {
      if (cancelled) return;
      for (const instance of instancesRef.current.values()) {
        try {
          instance.term.options.fontFamily = resolveTerminalFontFamily(next.fontFamily);
          instance.term.options.fontSize = next.fontSize;
          instance.term.options.cursorStyle = xtermCursorStyle(next.cursor);
          instance.term.options.scrollback = xtermScrollback(next.scrollbackMb);
        } catch {
          /* an option xterm rejects; keep the previous one */
        }
        if (instance.host.clientWidth <= 0 || instance.host.clientHeight <= 0) continue;
        try {
          instance.fit.fit();
        } catch {
          /* the host is not laid out */
        }
      }
    };
    const family = next.fontFamily.trim();
    if (family) {
      void ensureTerminalFont(family).finally(apply);
    } else {
      apply();
    }
    return () => {
      cancelled = true;
    };
  }, [config]);

  useEffect(() => {
    const roots = new Set(projects.map((project) => project.rootPath));
    for (const [root, instance] of instancesRef.current) {
      if (roots.has(root)) continue;
      disposeInstance(instance);
      instancesRef.current.delete(root);
    }
  }, [projects]);

  useEffect(
    () => () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      for (const instance of instancesRef.current.values()) disposeInstance(instance);
      instancesRef.current.clear();
    },
    [],
  );

  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = useApp.getState().terminal.panelHeight;
    const maxHeight = Math.max(
      MIN_HEIGHT,
      Math.min(MAX_HEIGHT, window.innerHeight - 160),
    );
    const onMove = (move: PointerEvent) => {
      const next = Math.min(maxHeight, Math.max(MIN_HEIGHT, startHeight - (move.clientY - startY)));
      useApp.getState().setTerminalPanelHeight(next);
    };
    const finish = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      document.body.classList.remove("resizing-terminal");
      void window.guanzhao.terminal
        .setPanelHeight(useApp.getState().terminal.panelHeight)
        .catch(() => undefined);
    };
    document.body.classList.add("resizing-terminal");
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  };

  const project = projects.find((item) => item.rootPath === rootPath);
  const projectName =
    project?.name || (rootPath ?? "").split(/[\\/]/).filter(Boolean).pop() || "终端";
  const title = running ? `终端 · ${projectName}` : `终端 · ${projectName}（已退出）`;

  return (
    <div
      className="terminal-dock"
      style={{ display: open ? "flex" : "none", height: `${panelHeight}px` }}
    >
      <div
        className="terminal-resizer"
        role="separator"
        aria-orientation="horizontal"
        aria-label="调整终端高度"
        title="拖动调整终端高度"
        onPointerDown={startResize}
      />
      <div className="terminal-head">
        <span className="terminal-title">{title}</span>
        <button
          type="button"
          className="terminal-icon-button"
          title="重启终端"
          aria-label="重启终端"
          onClick={() => {
            void window.guanzhao.terminal.restart().catch((err: Error) => {
              useApp.getState().reportNotice(err.message || "终端重启失败");
            });
            if (rootPath) instancesRef.current.get(rootPath)?.term.focus();
          }}
        >
          {restartIcon}
        </button>
        <button
          type="button"
          className="terminal-icon-button"
          title="关闭终端"
          aria-label="关闭终端"
          onClick={() => void useApp.getState().toggleTerminal()}
        >
          {closeIcon}
        </button>
      </div>
      <div className="terminal-stage">
        <div ref={hostsRef} className="terminal-hosts" />
      </div>
    </div>
  );
}


