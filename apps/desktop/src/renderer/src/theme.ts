/**
 * UI theme: light (default) / dark.
 *
 * Go-side preferences are authoritative (consistent across dev/packaged origins); localStorage
 * is only a first-paint cache so dark-mode users don't see light mode flash on page load.
 */
export type Theme = "light" | "dark";

const STORAGE_KEY = "guanzhao.theme";

export function normalizeTheme(value: unknown): Theme {
  return value === "dark" ? "dark" : "light";
}

export function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    /* Ignore when writes are unavailable (e.g. private mode) */
  }
}

export function cachedTheme(): Theme {
  try {
    return normalizeTheme(localStorage.getItem(STORAGE_KEY));
  } catch {
    return "light";
  }
}
