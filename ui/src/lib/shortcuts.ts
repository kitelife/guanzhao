/**
 * App-level keyboard shortcuts. Bindings are matched on the WebView keydown event and
 * persisted in localStorage (a pure UI preference, like the tab layout).
 */
export type ShortcutAction = "closeTab" | "closeAllTabs" | "openSettings";

export interface ShortcutBinding {
  /** Normalized `event.key` (letters lowercased, "space", "arrowup", …) */
  key: string;
  meta: boolean;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
}

export type ShortcutMap = Record<ShortcutAction, ShortcutBinding>;

export interface ShortcutActionInfo {
  id: ShortcutAction;
  label: string;
  description: string;
  defaultValue: ShortcutBinding;
}

const STORAGE_KEY = "guanzhao.shortcuts";

const binding = (
  key: string,
  modifiers: Partial<Omit<ShortcutBinding, "key">> = {},
): ShortcutBinding => ({
  key,
  meta: true,
  ctrl: false,
  alt: false,
  shift: false,
  ...modifiers,
});

export const SHORTCUT_ACTIONS: ShortcutActionInfo[] = [
  {
    id: "closeTab",
    label: "关闭当前标签页",
    description: "关闭当前正在查看的文档",
    defaultValue: binding("w"),
  },
  {
    id: "closeAllTabs",
    label: "关闭所有标签页",
    description: "关闭编辑器里全部已打开的文档",
    defaultValue: binding("w", { shift: true }),
  },
  {
    id: "openSettings",
    label: "打开设置",
    description: "打开设置面板",
    defaultValue: binding(","),
  },
];

export function defaultShortcuts(): ShortcutMap {
  const map = {} as ShortcutMap;
  for (const action of SHORTCUT_ACTIONS) map[action.id] = { ...action.defaultValue };
  return map;
}

const MODIFIER_KEYS = new Set(["meta", "shift", "control", "alt", "altgraph", "capslock"]);

export function normalizeKey(key: string): string {
  if (key === " " || key === "Spacebar") return "space";
  return key.toLowerCase();
}

export function bindingFromEvent(event: KeyboardEvent): ShortcutBinding | null {
  const key = normalizeKey(event.key);
  if (!key || MODIFIER_KEYS.has(key)) return null;
  // Require a real modifier so plain typing can never trigger an app action.
  if (!event.metaKey && !event.ctrlKey && !event.altKey) return null;
  return {
    key,
    meta: event.metaKey,
    ctrl: event.ctrlKey,
    alt: event.altKey,
    shift: event.shiftKey,
  };
}

export function matchesShortcut(event: KeyboardEvent, value: ShortcutBinding): boolean {
  if (
    event.metaKey !== value.meta ||
    event.ctrlKey !== value.ctrl ||
    event.altKey !== value.alt ||
    event.shiftKey !== value.shift
  ) {
    return false;
  }
  return normalizeKey(event.key) === value.key;
}

export function sameBinding(a: ShortcutBinding, b: ShortcutBinding): boolean {
  return (
    a.key === b.key && a.meta === b.meta && a.ctrl === b.ctrl && a.alt === b.alt && a.shift === b.shift
  );
}

const KEY_LABELS: Record<string, string> = {
  space: "Space",
  enter: "↩",
  tab: "⇥",
  backspace: "⌫",
  delete: "⌦",
  arrowup: "↑",
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→",
};

/** macOS-style display order: ⌃⌥⇧⌘ + key. */
export function formatShortcut(value: ShortcutBinding): string {
  const parts: string[] = [];
  if (value.ctrl) parts.push("⌃");
  if (value.alt) parts.push("⌥");
  if (value.shift) parts.push("⇧");
  if (value.meta) parts.push("⌘");
  const key = KEY_LABELS[value.key] ?? (value.key.length === 1 ? value.key.toUpperCase() : value.key);
  parts.push(key);
  return parts.join("");
}

function isBinding(value: unknown): value is ShortcutBinding {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<ShortcutBinding>;
  return (
    typeof candidate.key === "string" &&
    candidate.key.length > 0 &&
    typeof candidate.meta === "boolean" &&
    typeof candidate.ctrl === "boolean" &&
    typeof candidate.alt === "boolean" &&
    typeof candidate.shift === "boolean"
  );
}

export function cachedShortcuts(): ShortcutMap {
  const map = defaultShortcuts();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return map;
    const parsed = JSON.parse(raw) as Partial<Record<ShortcutAction, unknown>>;
    for (const action of SHORTCUT_ACTIONS) {
      const value = parsed[action.id];
      if (isBinding(value)) map[action.id] = { ...value, key: normalizeKey(value.key) };
    }
  } catch {
    /* Keep defaults on unreadable storage */
  }
  return map;
}

export function saveShortcuts(map: ShortcutMap): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    /* localStorage may be unavailable; the in-memory preference still works */
  }
}
