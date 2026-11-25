/**
 * UI fonts: English primary font + Chinese fallback font; empty falls back to the system default.
 *
 * Font names come from the installed system font list, so they are quoted by name rather than
 * matched against a fixed allowlist. Hand-edited preference files may contain quotes,
 * backslashes, or control characters; these are stripped to avoid breaking the
 * CSS font-family declaration.
 *
 * Go-side preferences are authoritative (consistent across dev/packaged origins); localStorage
 * is only a first-paint cache so fonts don't fall back to defaults during page load.
 */
export interface FontSettings {
  english: string;
  chinese: string;
  /** Unified content font size (px); 0 = use each area's default size */
  size: number;
}

const STORAGE_KEY = "guanzhao.fonts";

export const MIN_CONTENT_FONT_SIZE = 10;
export const MAX_CONTENT_FONT_SIZE = 28;
export const DEFAULT_CONTENT_FONT_SIZE = 13;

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

function cssFamily(value: string): string | null {
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/["\\]/g, "")
    .trim();
  if (!cleaned || cleaned.length > 160) return null;
  return GENERIC_FAMILIES.has(cleaned.toLowerCase()) ? cleaned : `"${cleaned}"`;
}

/** Content areas (code, file tree, outline, questions, references) use the monospace stack
 * when unconfigured. */
export const DEFAULT_CONTENT_FONT =
  '"SF Mono", "JetBrains Mono", Consolas, monospace';

/** Build the CSS font-family; returns an empty string when neither is usable (defer to the
 * CSS system default). */
export function fontStack(fonts: FontSettings): string {
  const chosen: string[] = [];
  for (const value of [fonts.english, fonts.chinese]) {
    const css = value ? cssFamily(value) : null;
    if (!css || chosen.includes(css)) continue;
    chosen.push(css);
  }
  return chosen.length > 0 ? chosen.join(", ") : "";
}

/** Content font stack: falls back to the default monospace font when unconfigured. */
export function contentFontStack(fonts: FontSettings): string {
  return fontStack(fonts) || DEFAULT_CONTENT_FONT;
}

/** Content font size: 0 means use each area's default; Monaco receives the default value. */
export function contentFontSize(fonts: FontSettings): number {
  return fonts.size || DEFAULT_CONTENT_FONT_SIZE;
}

function normalizeFontSize(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  const size = Math.round(value);
  if (size <= 0) return 0;
  return Math.min(MAX_CONTENT_FONT_SIZE, Math.max(MIN_CONTENT_FONT_SIZE, size));
}

export function normalizeFonts(value: unknown): FontSettings {
  const record =
    value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  return {
    english: typeof record.english === "string" ? record.english.trim() : "",
    chinese: typeof record.chinese === "string" ? record.chinese.trim() : "",
    size: normalizeFontSize(record.size),
  };
}

export function applyFonts(fonts: FontSettings): void {
  const normalized = normalizeFonts(fonts);
  const root = document.documentElement;
  const stack = fontStack(normalized);
  if (stack) {
    root.style.setProperty("--font-ui", stack);
    root.style.setProperty("--font-content", stack);
  } else {
    root.style.removeProperty("--font-ui");
    root.style.removeProperty("--font-content");
  }
  if (normalized.size > 0) {
    root.style.setProperty("--content-font-size", `${normalized.size}px`);
  } else {
    root.style.removeProperty("--content-font-size");
  }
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
    return { english: "", chinese: "", size: 0 };
  }
}
