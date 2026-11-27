/**
 * Open-project tabs shown in the title bar. The list is a pure UI preference; each project's
 * reading session (open files, active file, scroll offsets) is stored by the Go side under
 * `reading-state.json`, so switching tabs restores the previous reading state.
 */
export interface ProjectTab {
  rootPath: string;
  name: string;
}

export interface StoredProjects {
  projects: ProjectTab[];
  active: string | null;
}

const STORAGE_KEY = "guanzhao.projects";

function isProjectTab(value: unknown): value is ProjectTab {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<ProjectTab>;
  return (
    typeof candidate.rootPath === "string" &&
    candidate.rootPath.trim().length > 0 &&
    typeof candidate.name === "string" &&
    candidate.name.trim().length > 0
  );
}

export function cachedProjects(): StoredProjects {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { projects: [], active: null };
    const parsed = JSON.parse(raw) as Partial<StoredProjects>;
    const seen = new Set<string>();
    const projects: ProjectTab[] = [];
    for (const item of Array.isArray(parsed.projects) ? parsed.projects : []) {
      if (!isProjectTab(item)) continue;
      const rootPath = item.rootPath.trim();
      if (seen.has(rootPath)) continue;
      seen.add(rootPath);
      projects.push({ rootPath, name: item.name.trim() });
    }
    const active =
      typeof parsed.active === "string" && seen.has(parsed.active.trim())
        ? parsed.active.trim()
        : (projects[0]?.rootPath ?? null);
    return { projects, active };
  } catch {
    return { projects: [], active: null };
  }
}

export function saveProjects(projects: ProjectTab[], active: string | null): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ projects, active }));
  } catch {
    /* localStorage may be unavailable; the in-memory list still works this session */
  }
}
