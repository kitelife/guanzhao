/**
 * Installed system font family list, used by the font pickers in Settings.
 *
 * The desktop app reads it through Go's Fonts service; browser previews cannot get the font
 * list and return an empty array, so the picker still keeps the "follow system" option.
 */
import { isMyGo } from "mygo-runtime";
import { Fonts } from "../mygo";

let cached: Promise<string[]> | null = null;

export function listSystemFonts(): Promise<string[]> {
  if (!cached) cached = loadSystemFonts();
  return cached;
}

/** Warms the list as Settings opens, before the font tab is shown. */
export function preloadSystemFonts(): void {
  void listSystemFonts().catch(() => {
    /* the picker still offers manual entry */
  });
}

async function loadSystemFonts(): Promise<string[]> {
  if (!isMyGo()) return [];
  const families = await Fonts.list();
  const seen = new Map<string, string>();
  for (const raw of families) {
    const name = raw.trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (!seen.has(key)) seen.set(key, name);
  }
  return [...seen.values()].sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: "base" }),
  );
}
