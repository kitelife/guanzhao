/**
 * Terminal defaults and the xterm.js presentation of the app's theme.
 */
import type { ITheme } from "@xterm/xterm";
import type { TerminalConfig } from "@guanzhao/protocol";
import { Fonts } from "../mygo";
import type { Theme } from "./theme";

/** A terminal font is always monospaced; this is the fallback when none is set. */
export const DEFAULT_TERMINAL_FONT =
  '"SF Mono", Menlo, Monaco, "JetBrains Mono", Consolas, "Courier New", monospace';

export const DEFAULT_TERMINAL_CONFIG: TerminalConfig = {
  shell: "",
  fontFamily: "",
  fontSize: 13,
  cursor: "block",
  scrollbackMb: 10,
  copyOnSelect: false,
  shellIntegration: false,
};

const LIGHT_ANSI = {
  black: "#1f2530",
  red: "#c0392b",
  green: "#18794e",
  yellow: "#8a6200",
  blue: "#2563eb",
  magenta: "#9a2fa8",
  cyan: "#0f766e",
  white: "#cbd5e1",
  brightBlack: "#64748b",
  brightRed: "#e74c3c",
  brightGreen: "#22a06b",
  brightYellow: "#b7791f",
  brightBlue: "#4c9aff",
  brightMagenta: "#a855f7",
  brightCyan: "#06b6d4",
  brightWhite: "#0f172a",
};

const DARK_ANSI = {
  black: "#1c2128",
  red: "#e06c75",
  green: "#98c379",
  yellow: "#e5c07b",
  blue: "#61afef",
  magenta: "#c678dd",
  cyan: "#56b6c2",
  white: "#d8dee9",
  brightBlack: "#5c6370",
  brightRed: "#f47067",
  brightGreen: "#4ade80",
  brightYellow: "#e3b341",
  brightBlue: "#4c9aff",
  brightMagenta: "#d2a8ff",
  brightCyan: "#56d4dd",
  brightWhite: "#f0f4f8",
};

export function normalizeTerminalConfig(config: TerminalConfig): TerminalConfig {
  return {
    ...config,
    fontSize: clamp(config.fontSize || 13, 9, 32),
    scrollbackMb: clamp(config.scrollbackMb || 10, 1, 100),
    cursor: config.cursor === "bar" || config.cursor === "underline" ? config.cursor : "block",
  };
}

export function resolveTerminalFontFamily(family: string): string {
  const value = family.trim();
  if (!value) return DEFAULT_TERMINAL_FONT;
  // An unavailable font falls back to the page's proportional UI font, which
  // xterm then lays out in monospace cells: the wide gaps users see.
  if (!fontAvailable(value)) return DEFAULT_TERMINAL_FONT;
  if (!isMonospaceFont(value)) return DEFAULT_TERMINAL_FONT;
  return value;
}

export type TerminalFontStatus = { available: boolean; monospace: boolean };

const loadedFonts = new Map<string, Promise<boolean>>();

/**
 * Makes a user-installed font available to the WebView. WKWebView does not
 * always reach fonts under ~/Library/Fonts; registering the file through
 * @font-face gives xterm the same font for measuring cells and for drawing.
 */
export async function ensureTerminalFont(family: string): Promise<boolean> {
  const value = family.trim();
  if (!value) return true;
  if (isMonospaceFont(value)) return true;
  if (value.includes(",")) return false;
  let loading = loadedFonts.get(value);
  if (!loading) {
    loading = loadTerminalFont(value);
    loadedFonts.set(value, loading);
  }
  return loading;
}

async function loadTerminalFont(family: string): Promise<boolean> {
  try {
    const font = await Fonts.load(family);
    const bytes = base64ToBytes(font.data);
    const face = new FontFace(family, bytes.buffer as ArrayBuffer);
    await face.load();
    document.fonts.add(face);
    fontMetrics.delete(family);
    return isMonospaceFont(family);
  } catch {
    return false;
  }
}

/** Loads the font, then tells whether it can be used as a monospace font. */
export async function detectTerminalFont(family: string): Promise<TerminalFontStatus> {
  const value = family.trim();
  if (!value) return { available: true, monospace: true };
  const monospace = await ensureTerminalFont(value);
  return { available: monospace || fontAvailable(value), monospace };
}

/** Tells whether the WebView can resolve the font at all. */
export function fontAvailable(family: string): boolean {
  const value = family.trim();
  if (!value || typeof document === "undefined") return true;
  try {
    return document.fonts.check(`16px ${fontCssFamily(value)}`);
  } catch {
    return true;
  }
}

/** CSS font-family reference for measuring or loading one family or a list. */
export function fontCssFamily(family: string): string {
  const generic = new Set([
    "serif", "sans-serif", "monospace", "cursive", "fantasy",
    "system-ui", "ui-serif", "ui-sans-serif", "ui-monospace", "ui-rounded",
  ]);
  return family
    .split(",")
    .map((part) => {
      const value = part.trim();
      if (!value) return "";
      if (generic.has(value.toLowerCase())) return value;
      if (/^(['"]).*\1$/.test(value)) return value;
      return `"${value.replace(/"/g, '\\"')}"`;
    })
    .filter(Boolean)
    .join(", ");
}

const fontMetrics = new Map<string, boolean>();
let measureContext: CanvasRenderingContext2D | null | undefined;

/** Tells whether a CSS font family renders Latin text at a single advance. */
export function isMonospaceFont(family: string): boolean {
  const value = family.trim();
  if (!value || typeof document === "undefined") return true;
  if (!fontAvailable(value)) return false;
  const cached = fontMetrics.get(value);
  if (cached !== undefined) return cached;
  if (measureContext === undefined) {
    measureContext = document.createElement("canvas").getContext("2d");
  }
  const context = measureContext;
  if (!context) {
    fontMetrics.set(value, true);
    return true;
  }
  // A single family name with spaces must be quoted in the CSS font shorthand.
  const cssFont = `16px ${fontCssFamily(value)}`;
  let result = true;
  try {
    context.font = cssFont;
    const narrow = context.measureText("iiiiiiiiii").width;
    const wide = context.measureText("WWWWWWWWWW").width;
    result = Math.abs(narrow - wide) < 0.5;
  } catch {
    result = true;
  }
  fontMetrics.set(value, result);
  return result;
}

export function xtermTheme(theme: Theme): ITheme {
  const css = getComputedStyle(document.documentElement);
  const read = (name: string) => css.getPropertyValue(name).trim();
  const ansi = theme === "dark" ? DARK_ANSI : LIGHT_ANSI;
  return {
    background: read("--bg-panel") || (theme === "dark" ? "#161b22" : "#ffffff"),
    foreground: read("--fg") || (theme === "dark" ? "#d8dee9" : "#1f2530"),
    cursor: read("--accent") || (theme === "dark" ? "#4c9aff" : "#2563eb"),
    cursorAccent: read("--bg-panel") || (theme === "dark" ? "#161b22" : "#ffffff"),
    selectionBackground: read("--bg-active") || (theme === "dark" ? "#223047" : "#dee9fb"),
    ...ansi,
  };
}

export function xtermCursorStyle(cursor: string): "block" | "bar" | "underline" {
  if (cursor === "bar" || cursor === "underline") return cursor;
  return "block";
}

export function xtermScrollback(scrollbackMb: number): number {
  return Math.min(50000, Math.max(1000, scrollbackMb * 1000));
}

export function base64ToBytes(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}
