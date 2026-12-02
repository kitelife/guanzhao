/**
 * Last conversation per project. Only the session id is stored: the transcript itself lives in
 * the Go-side session store, so on project open we replay that id to restore the Q&A thread.
 * Keyed by root path, like the open-project tab list.
 */
const STORAGE_KEY = "guanzhao.projectSessions";

function readMap(): Record<string, string> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const map: Record<string, string> = {};
    for (const [rootPath, sessionId] of Object.entries(parsed as Record<string, unknown>)) {
      if (rootPath.trim() && typeof sessionId === "string" && sessionId.trim()) {
        map[rootPath] = sessionId.trim();
      }
    }
    return map;
  } catch {
    return {};
  }
}

export function cachedSessionFor(rootPath: string): string | null {
  return readMap()[rootPath] ?? null;
}

/** Remember the project's current session; a null/empty id forgets it. */
export function saveSessionFor(rootPath: string | null, sessionId: string | null): void {
  if (!rootPath) return;
  const map = readMap();
  if (sessionId && sessionId.trim()) map[rootPath] = sessionId.trim();
  else delete map[rootPath];
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    /* localStorage may be unavailable; the in-memory conversation still works this session */
  }
}
