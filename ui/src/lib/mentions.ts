/**
 * `@` file mentions for the question composer.
 *
 * Typing "@" opens a picker rooted at the project; every further character narrows the
 * suggestion list by path prefix (directories keep the picker open: "src/" lists the
 * contents of src). Paths come from `workspace.listPaths`, directories suffixed with "/".
 */

export interface MentionToken {
  /** Index of the "@" that opened the mention. */
  start: number;
  /** Text typed after "@" up to the caret. */
  query: string;
}

/** Preceding characters that make "@" part of an email address rather than a mention. */
const WORD_CHAR = /[A-Za-z0-9._%+-]/;

/** Finds the mention under the caret, or null when the caret is not inside one. */
export function activeMention(value: string, caret: number): MentionToken | null {
  if (caret < 0) return null;
  const at = value.lastIndexOf("@", Math.max(0, caret - 1));
  if (at < 0 || at >= caret) return null;
  if (at > 0 && WORD_CHAR.test(value[at - 1])) return null;
  const query = value.slice(at + 1, caret);
  if (/[\s\n]/.test(query)) return null;
  return { start: at, query };
}

function basename(path: string): string {
  const clean = path.endsWith("/") ? path.slice(0, -1) : path;
  const slash = clean.lastIndexOf("/");
  return slash < 0 ? clean : clean.slice(slash + 1);
}

/**
 * Narrows project paths to the suggestions for `query`.
 *
 * - Empty query: only root-level entries, so "@" opens the project root;
 * - Otherwise path prefixes win, and when the query has no "/" a basename prefix match
 *   is appended so "@ChatP" still finds deep files.
 */
export function filterMentionPaths(paths: string[], query: string, limit = 50): string[] {
  if (!query) {
    const roots: string[] = [];
    for (const path of paths) {
      const clean = path.endsWith("/") ? path.slice(0, -1) : path;
      if (!clean.includes("/")) roots.push(path);
      if (roots.length >= limit) break;
    }
    return roots;
  }
  const needle = query.toLowerCase();
  const byPath: string[] = [];
  const byName: string[] = [];
  const loose = !needle.includes("/");
  for (const path of paths) {
    const lower = path.toLowerCase();
    if (lower === needle) continue;
    if (lower.startsWith(needle)) {
      byPath.push(path);
      if (byPath.length >= limit) break;
      continue;
    }
    if (loose && basename(path).toLowerCase().startsWith(needle)) byName.push(path);
  }
  return [...byPath, ...byName].slice(0, limit);
}

/** Replaces the mention under `caret` with `@path`; files get a trailing space to end it. */
export function applyMention(
  value: string,
  token: MentionToken,
  caret: number,
  path: string,
): { value: string; caret: number } {
  const isDir = path.endsWith("/");
  const spacer = !isDir && !/^\s/.test(value.slice(caret)) ? " " : "";
  const insert = `@${path}${spacer}`;
  return {
    value: value.slice(0, token.start) + insert + value.slice(caret),
    caret: token.start + insert.length,
  };
}
