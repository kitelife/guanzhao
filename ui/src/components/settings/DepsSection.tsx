/**
 * Dependency sources settings: app-level (preferences.json) and project-level
 * (.guanzhao/deps.json) lists; the project list needs a one-time trust
 * confirmation before the chat tools can read it. Each merged source also
 * shows its lexical index status with a manual rebuild button.
 */
import { useEffect, useState } from "react";
import { Field, SectionHead } from "./primitives";
import type { DependencyConfig, DepIndexStats, ProjectDepsView } from "@guanzhao/protocol";

interface DraftRow {
  name: string;
  path: string;
}

function toRows(list: DependencyConfig[] | undefined): DraftRow[] {
  return (list ?? []).map((d) => ({ name: d.name, path: d.path }));
}

function toConfig(rows: DraftRow[]): DependencyConfig[] {
  return rows
    .map((r) => ({ name: r.name.trim(), path: r.path.trim() }))
    .filter((r) => r.name !== "" && r.path !== "");
}

function DepRows({
  rows,
  onChange,
  disabled,
}: {
  rows: DraftRow[];
  onChange: (rows: DraftRow[]) => void;
  disabled?: boolean;
}) {
  const update = (index: number, patch: Partial<DraftRow>) => {
    onChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  };
  return (
    <div className="deps-rows">
      {rows.map((row, i) => (
        <div className="deps-row" key={i}>
          <input
            className="settings-input deps-name"
            value={row.name}
            disabled={disabled}
            placeholder="依赖名（如 mygo）"
            aria-label={`依赖名 ${i + 1}`}
            onChange={(e) => update(i, { name: e.target.value })}
          />
          <input
            className="settings-input mono deps-path"
            value={row.path}
            disabled={disabled}
            placeholder="本地代码库绝对路径（如 ~/github/mygo）"
            aria-label={`依赖路径 ${i + 1}`}
            onChange={(e) => update(i, { path: e.target.value })}
          />
          <button
            type="button"
            className="settings-action subtle"
            disabled={disabled}
            aria-label={`删除依赖 ${row.name || i + 1}`}
            onClick={() => onChange(rows.filter((_, j) => j !== i))}
          >
            删除
          </button>
        </div>
      ))}
      <button
        type="button"
        className="settings-action"
        disabled={disabled}
        onClick={() => onChange([...rows, { name: "", path: "" }])}
      >
        添加依赖
      </button>
    </div>
  );
}

export function DepsSection() {
  const [globalRows, setGlobalRows] = useState<DraftRow[]>([]);
  const [globalMsg, setGlobalMsg] = useState("");
  const [savingGlobal, setSavingGlobal] = useState(false);
  const [project, setProject] = useState<ProjectDepsView | null>(null);
  const [projectRows, setProjectRows] = useState<DraftRow[]>([]);
  const [projectMsg, setProjectMsg] = useState("");
  const [savingProject, setSavingProject] = useState(false);
  const [depStats, setDepStats] = useState<DepIndexStats[]>([]);
  const [rebuilding, setRebuilding] = useState<string | null>(null);

  const applyProject = (view: ProjectDepsView) => {
    setProject(view);
    const projectScoped = view.needsTrust
      ? view.deps
      : view.deps.filter((d) => d.scope === "project");
    setProjectRows(toRows(projectScoped.map((d) => ({ name: d.name, path: d.path }))));
  };

  const refreshStats = async () => {
    try {
      setDepStats(await window.guanzhao.settings.depIndexStats());
    } catch {
      // Project may have been switched; the next open refreshes again.
    }
  };

  useEffect(() => {
    void (async () => {
      setGlobalRows(toRows(await window.guanzhao.settings.dependencies()));
      applyProject(await window.guanzhao.settings.projectDeps());
      await refreshStats();
    })();
  }, []);

  // Keep statuses live while a background (lazy-warm) build is running.
  useEffect(() => {
    if (!depStats.some((s) => s.building)) return;
    const timer = setInterval(() => void refreshStats(), 1500);
    return () => clearInterval(timer);
  }, [depStats]);

  const saveGlobal = async () => {
    setSavingGlobal(true);
    setGlobalMsg("");
    try {
      const list = await window.guanzhao.settings.saveDependencies(toConfig(globalRows));
      setGlobalRows(toRows(list));
      setGlobalMsg(`已保存 ${list.length} 个全局依赖`);
      applyProject(await window.guanzhao.settings.projectDeps());
      await refreshStats();
    } catch (err) {
      setGlobalMsg(`保存失败：${(err as Error).message}`);
    } finally {
      setSavingGlobal(false);
    }
  };

  const saveProject = async () => {
    if (!project) return;
    setSavingProject(true);
    setProjectMsg("");
    try {
      applyProject(await window.guanzhao.settings.saveProjectDeps(toConfig(projectRows)));
      setProjectMsg("已写入 .guanzhao/deps.json");
      await refreshStats();
    } catch (err) {
      setProjectMsg(`保存失败：${(err as Error).message}`);
    } finally {
      setSavingProject(false);
    }
  };

  const decideTrust = async (trusted: boolean) => {
    if (!project) return;
    try {
      applyProject(await window.guanzhao.settings.trustProjectDeps(project.rootPath, trusted));
      setProjectMsg(trusted ? "已信任该项目的依赖配置" : "已拒绝该项目的依赖配置");
      await refreshStats();
    } catch (err) {
      setProjectMsg(`操作失败：${(err as Error).message}`);
    }
  };

  const rebuild = async (name: string) => {
    setRebuilding(name);
    try {
      setDepStats(await window.guanzhao.settings.rebuildDepIndex(name));
    } catch (err) {
      setProjectMsg(`重建失败：${(err as Error).message}`);
    } finally {
      setRebuilding(null);
    }
  };

  const statOf = (path: string) => depStats.find((s) => s.path === path);
  const statusOf = (stat: DepIndexStats | undefined) => {
    if (!stat) return { cls: "idle", text: "未构建" };
    if (stat.building) return { cls: "idle", text: "构建中…" };
    if (!stat.indexed) return { cls: "warn", text: "索引为空" };
    return { cls: "ok", text: `${stat.files} 文件 / ${stat.symbols} 符号` };
  };

  return (
    <section className="settings-section">
      <SectionHead
        title="依赖源"
        desc="把依赖库的本地代码库暴露给只读工具：回答中可经 dep:<依赖名>/<相对路径> 检索与精读依赖源码。"
      />

      <h4 className="settings-subhead">全局依赖（所有项目可用）</h4>
      <DepRows rows={globalRows} onChange={setGlobalRows} disabled={savingGlobal} />
      <div className="settings-actions-row">
        <button
          type="button"
          className="settings-action primary"
          disabled={savingGlobal}
          onClick={() => void saveGlobal()}
        >
          {savingGlobal ? "保存中…" : "保存全局依赖"}
        </button>
      </div>
      {globalMsg && <p className="settings-message">{globalMsg}</p>}
      <p className="settings-help">
        路径需为本机已存在的目录（支持 ~ 前缀）；依赖名在合并后的列表中需唯一，项目级同名配置会覆盖全局。
      </p>

      {project ? (
        <>
          <h4 className="settings-subhead">当前项目（.guanzhao/deps.json）</h4>
          {project.needsTrust && (
            <div className="deps-trust-banner" role="alert">
              <p>
                该项目携带依赖配置，确认信任后 AI 才能读取这些目录：
                {project.deps.map((d) => ` ${d.name}（${d.path}）`)}
              </p>
              <div className="settings-actions-row">
                <button
                  type="button"
                  className="settings-action primary"
                  onClick={() => void decideTrust(true)}
                >
                  信任
                </button>
                <button type="button" className="settings-action" onClick={() => void decideTrust(false)}>
                  拒绝
                </button>
              </div>
            </div>
          )}
          <DepRows rows={projectRows} onChange={setProjectRows} disabled={savingProject} />
          <div className="settings-actions-row">
            <button
              type="button"
              className="settings-action primary"
              disabled={savingProject}
              onClick={() => void saveProject()}
            >
              {savingProject ? "保存中…" : "保存项目依赖"}
            </button>
            {project.trusted && !project.needsTrust && (
              <button type="button" className="settings-action" onClick={() => void decideTrust(false)}>
                撤销信任
              </button>
            )}
          </div>
          {projectMsg && <p className="settings-message">{projectMsg}</p>}
          <Field label="合并结果" help="生效中的依赖源（全局 + 已信任的项目配置）及其词法索引状态">
            {project.deps.length === 0 ? (
              <span className="settings-inline-hint">无</span>
            ) : (
              <div className="deps-rows">
                {project.deps.map((dep) => {
                  const stat = statOf(dep.path);
                  const status = statusOf(stat);
                  return (
                    <div className="deps-row deps-status-row" key={dep.name + dep.path}>
                      <span className="provider-name">
                        {dep.name}
                        {!dep.available && <span className="status-pill warn">路径不可用</span>}
                      </span>
                      <code className="lsp-command" title={dep.path}>
                        {dep.path}
                      </code>
                      <span className={`status-pill ${status.cls}`}>{status.text}</span>
                      <button
                        type="button"
                        className="settings-action subtle"
                        disabled={!dep.available || rebuilding !== null}
                        onClick={() => void rebuild(dep.name)}
                      >
                        {rebuilding === dep.name ? "重建中…" : "重建索引"}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </Field>
          <p className="settings-help">
            项目配置可随 git 共享；相对路径按项目根解析。未信任前项目配置不会生效。索引为纯词法（BM25 +
            符号表），首次检索时自动构建，依赖库更新后可手动重建。
          </p>
        </>
      ) : (
        <p className="settings-help">尚未打开项目。</p>
      )}
    </section>
  );
}
