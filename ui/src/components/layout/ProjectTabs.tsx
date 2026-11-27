import { useEffect, useRef } from "react";
import { useApp } from "../../stores/app";
import type { ProjectTab } from "../../lib/projects";

function parentName(rootPath: string): string {
  const parts = rootPath.split(/[\\/]/).filter(Boolean);
  return parts.length > 1 ? parts[parts.length - 2] : "";
}

function displayName(project: ProjectTab, projects: ProjectTab[]): string {
  const duplicates = projects.filter((item) => item.name === project.name).length;
  if (duplicates <= 1) return project.name;
  const parent = parentName(project.rootPath);
  return parent ? `${parent}/${project.name}` : project.name;
}

/** Project switcher in the middle of the title bar: one scrollable row of project tabs. */
export function ProjectTabs() {
  const projects = useApp((s) => s.projects);
  const rootPath = useApp((s) => s.rootPath);
  const switching = useApp((s) => s.workspaceSwitching);
  const openWorkspace = useApp((s) => s.openWorkspace);
  const openWorkspaceAt = useApp((s) => s.openWorkspaceAt);
  const closeProject = useApp((s) => s.closeProject);
  const stripRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!rootPath) return;
    const active = stripRef.current?.querySelector<HTMLElement>(".project-tab.active");
    active?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [rootPath]);

  return (
    <div
      className={switching ? "project-tabs switching" : "project-tabs"}
      aria-busy={switching}
      onWheel={(event) => {
        const strip = stripRef.current;
        if (!strip) return;
        if (strip.scrollWidth <= strip.clientWidth) return;
        if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
        strip.scrollLeft += event.deltaY;
      }}
    >
      <div className="project-tab-scroll" role="tablist" aria-label="已打开的项目" ref={stripRef}>
        {projects.map((project) => {
          const active = project.rootPath === rootPath;
          return (
            <div
              key={project.rootPath}
              className={active ? "project-tab active" : "project-tab"}
              role="presentation"
            >
              <button
                type="button"
                role="tab"
                aria-selected={active}
                className="project-tab-main"
                title={project.rootPath}
                disabled={switching}
                onClick={() => {
                  if (!active) void openWorkspaceAt(project.rootPath);
                }}
              >
                <span className="project-tab-name">{displayName(project, projects)}</span>
              </button>
              {projects.length > 1 && (
                <button
                  type="button"
                  className="project-tab-close"
                  title={`从标题栏移除 ${project.name}`}
                  aria-label={`从标题栏移除 ${project.name}`}
                  disabled={switching}
                  onClick={(event) => {
                    event.stopPropagation();
                    void closeProject(project.rootPath);
                  }}
                >
                  <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                    <path d="M3 3l6 6M9 3l-6 6" />
                  </svg>
                </button>
              )}
            </div>
          );
        })}
      </div>
      <button
        type="button"
        className={projects.length === 0 ? "project-add with-label" : "project-add"}
        title="打开另一个项目"
        aria-label="打开另一个项目"
        disabled={switching}
        onClick={() => void openWorkspace()}
      >
        <svg viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <path d="M7 2.5v9M2.5 7h9" />
        </svg>
        {projects.length === 0 && <span>打开项目</span>}
      </button>
    </div>
  );
}
