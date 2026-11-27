/** Editor tab strip layout preference. Pure UI state, persisted in WebView localStorage. */
export type TabLayout = "single" | "wrap";

const STORAGE_KEY = "guanzhao.tab-layout";

export function normalizeTabLayout(value: string | null): TabLayout {
  return value === "wrap" ? "wrap" : "single";
}

export function cachedTabLayout(): TabLayout {
  try {
    return normalizeTabLayout(localStorage.getItem(STORAGE_KEY));
  } catch {
    return "single";
  }
}

export function saveTabLayout(layout: TabLayout): void {
  try {
    localStorage.setItem(STORAGE_KEY, layout);
  } catch {
    /* localStorage may be unavailable; the in-memory preference still works this session */
  }
}
