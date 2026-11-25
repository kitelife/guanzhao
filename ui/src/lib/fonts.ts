/**
 * Per-region fonts for the three reading columns.
 *
 * Each region (side panel / editor / chat & notes) has its own English primary font,
 * Chinese fallback font and size. Font names come from the installed system font list,
 * so they are quoted by name rather than matched against a fixed allowlist. Hand-edited
 * preference files may contain quotes, backslashes, or control characters; these are
 * stripped to avoid breaking the CSS font-family declaration.
 *
 * Go-side preferences are authoritative (consistent across dev/packaged origins); localStorage
 * is only a first-paint cache so fonts don't fall back to defaults during page load.
 */
export interface FontGroupSettings {
  english: string;
  chinese: string;
  /** Region font size (px); 0 = the region's default size. */
  size: number;
}

export interface FontSettings {
  /** Files / outline / problems / references column. */
  sidebar: FontGroupSettings;
  /** Monaco editor and its plain-text fallback. */
  editor: FontGroupSettings;
  /** Ask / notes column (including the note editor). */
  chat: FontGroupSettings;
}

export type FontRegion = keyof FontSettings;

const STORAGE_KEY = "guanzhao.fonts";

export const MIN_FONT_SIZE = 10;
export const MAX_FONT_SIZE = 28;

/** Default sizes used by Monaco and the settings previews (blank keeps the CSS defaults). */
export const DEFAULT_SIDEBAR_FONT_SIZE = 12;
export const DEFAULT_EDITOR_FONT_SIZE = 13;
export const DEFAULT_CHAT_FONT_SIZE = 12.5;

/** Generic font families are CSS keywords and must not be quoted. */
const GENERIC_FAMILIES = new Set([
  "system-ui",
  "sans-serif",
  "serif",
  "monospace",
  "ui-monospace",
  "ui-sans-serif",
  "ui-serif",
]);

/** Default stacks per region when no font is configured. */
export const DEFAULT_SIDEBAR_FONT =
  '"SF Mono", "JetBrains Mono", Consolas, monospace';
export const DEFAULT_EDITOR_FONT =
  '"SF Mono", "JetBrains Mono", Consolas, monospace';
export const DEFAULT_CHAT_FONT =
  '-apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';

export const EMPTY_FONT_GROUP: FontGroupSettings = {
  english: "",
  chinese: "",
  size: 0,
};

export function emptyFontSettings(): FontSettings {
  return {
    sidebar: { ...EMPTY_FONT_GROUP },
    editor: { ...EMPTY_FONT_GROUP },
    chat: { ...EMPTY_FONT_GROUP },
  };
}

function cssFamily(value: string): string | null {
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/["\\]/g, "")
    .trim();
  if (!cleaned || cleaned.length > 160) return null;
  return GENERIC_FAMILIES.has(cleaned.toLowerCase()) ? cleaned : `"${cleaned}"`;
}

/** Build the CSS font-family for one region; empty when neither font is usable. */
export function fontStack(group: FontGroupSettings): string {
  const chosen: string[] = [];
  for (const value of [group.english, group.chinese]) {
    const css = value ? cssFamily(value) : null;
    if (!css || chosen.includes(css)) continue;
    chosen.push(css);
  }
  return chosen.length > 0 ? chosen.join(", ") : "";
}

export function regionFontStack(
  fonts: FontSettings,
  region: FontRegion,
): string {
  return fontStack(fonts[region]);
}

/** Editor font stack: falls back to the default monospace font when unconfigured. */
export function editorFontStack(fonts: FontSettings): string {
  return regionFontStack(fonts, "editor") || DEFAULT_EDITOR_FONT;
}

/** Editor font size: 0 means use the default; Monaco receives the default value. */
export function editorFontSize(fonts: FontSettings): number {
  return fonts.editor.size || DEFAULT_EDITOR_FONT_SIZE;
}

export function defaultFontSize(region: FontRegion): number {
  if (region === "sidebar") return DEFAULT_SIDEBAR_FONT_SIZE;
  if (region === "editor") return DEFAULT_EDITOR_FONT_SIZE;
  return DEFAULT_CHAT_FONT_SIZE;
}

export function defaultFontStack(region: FontRegion): string {
  if (region === "chat") return DEFAULT_CHAT_FONT;
  if (region === "sidebar") return DEFAULT_SIDEBAR_FONT;
  return DEFAULT_EDITOR_FONT;
}

function normalizeFontSize(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  const size = Math.round(value);
  if (size <= 0) return 0;
  return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, size));
}

function normalizeGroup(value: unknown): FontGroupSettings {
  const record =
    value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  return {
    english: typeof record.english === "string" ? record.english.trim() : "",
    chinese: typeof record.chinese === "string" ? record.chinese.trim() : "",
    size: normalizeFontSize(record.size),
  };
}

export function normalizeFonts(value: unknown): FontSettings {
  const record =
    value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const grouped = ["sidebar", "editor", "chat"].some(
    (key) => record[key] !== undefined,
  );
  if (!grouped) {
    // Legacy cached config had one flat font for all content areas.
    const legacy = normalizeGroup(record);
    return {
      sidebar: { ...legacy },
      editor: { ...legacy },
      chat: { ...legacy },
    };
  }
  return {
    sidebar: normalizeGroup(record.sidebar),
    editor: normalizeGroup(record.editor),
    chat: normalizeGroup(record.chat),
  };
}

function applyRegion(fonts: FontSettings, region: FontRegion): void {
  const root = document.documentElement;
  const stack = fontStack(fonts[region]);
  const size = fonts[region].size;
  const fontVar = `--font-${region}`;
  const sizeVar = `--${region}-font-size`;
  if (stack) {
    root.style.setProperty(fontVar, stack);
  } else {
    root.style.removeProperty(fontVar);
  }
  if (size > 0) {
    root.style.setProperty(sizeVar, `${size}px`);
  } else {
    root.style.removeProperty(sizeVar);
  }
}

export function applyFonts(fonts: FontSettings): void {
  const normalized = normalizeFonts(fonts);
  applyRegion(normalized, "sidebar");
  applyRegion(normalized, "editor");
  applyRegion(normalized, "chat");
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    /* Ignore when writes are unavailable (e.g. private mode) */
  }
}

export function cachedFonts(): FontSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return normalizeFonts(raw ? JSON.parse(raw) : null);
  } catch {
    return emptyFontSettings();
  }
}
