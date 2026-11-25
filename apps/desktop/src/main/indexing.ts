/**
 * IndexRuntime —— 索引服务生命周期（词法建库 + 文件监听增量 + 后台向量回填 + 进度事件）。
 *
 * 竞态要点：
 * - 切换项目时旧构建可能仍在 await 中返回，所有回调/续写都必须校验 generation；
 * - `attach` 返回本次构建产生的 service（已过期则返回 null），调用方据此决定是否挂载上下文；
 * - 进度事件只从当前 generation 发出，避免旧项目进度污染新项目 UI。
 */
import { createHash } from "node:crypto";
import path from "node:path";
import {
  IndexService,
  openDb,
  type Db,
  type EmbeddingProvider,
  type IndexFileSource,
  type IndexProgress,
} from "@guanzhao/indexer";
import { languageByPath } from "@guanzhao/lang-registry";
import type { WorkspaceService } from "./workspace";

/** 文件变更合并窗口（编辑器保存往往触发多次事件） */
const CHANGE_DEBOUNCE_MS = 400;
/** 增量写入后延迟回填向量，避免连续保存时反复调用 embedding 端点 */
const VECTOR_DEBOUNCE_MS = 3_000;

export class IndexRuntime {
  private db: Db | null = null;
  private service: IndexService | null = null;
  private building = false;
  private buildingVectors = false;
  private generation = 0;
  private vectorRun = 0;
  private stopWatch: (() => void) | null = null;
  private pending = new Set<string>();
  private changeTimer: ReturnType<typeof setTimeout> | null = null;
  private vectorTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private getEmbedder: () => EmbeddingProvider | null = () => null) {}

  dbPath = "";

  /**
   * 打开工作区：建库 → 词法构建 → 挂监听 → 后台向量回填。
   * 返回本次构建的 IndexService；若期间切换了工作区则返回 null（调用方不要挂载）。
   */
  async attach(
    workspace: WorkspaceService,
    userDataDir: string,
    onProgress: (p: IndexProgress) => void,
  ): Promise<IndexService | null> {
    this.close();
    const generation = ++this.generation;
    const rootPath = workspace.rootPath;
    if (!rootPath) return null;
    const dbDir = path.join(userDataDir, "index");
    const dbPath = path.join(dbDir, `${createHash("sha1").update(rootPath).digest("hex").slice(0, 16)}.db`);
    const { mkdirSync } = await import("node:fs");
    mkdirSync(dbDir, { recursive: true });

    const db = openDb(dbPath);
    const source: IndexFileSource = {
      listFiles: () => workspace.listSourceFiles(),
      readFile: (rel) => workspace.readFile(rel).then((d) => d.text),
    };
    const service = new IndexService(db, source, this.getEmbedder);
    this.db = db;
    this.service = service;
    this.dbPath = dbPath;

    this.building = true;
    try {
      await service.build((p) => {
        if (generation === this.generation) onProgress({ ...p, phase: "lexical" });
      });
    } finally {
      if (generation === this.generation) this.building = false;
    }
    if (generation !== this.generation) return null;

    // 文件监听：仅当前 generation 生效
    this.stopWatch = workspace.watchSourceChanges((relPath) => {
      if (generation !== this.generation) return;
      this.enqueueChange(relPath, workspace, onProgress);
    });

    // 向量回填可能耗时/依赖网络：后台进行，不阻塞 MCP 配置与阅读
    void this.buildVectorsSafe(onProgress);
    return service;
  }

  get index(): IndexService | null {
    return this.service;
  }

  get isBuilding(): boolean {
    return this.building;
  }

  get isBuildingVectors(): boolean {
    return this.buildingVectors;
  }

  /** 设置页"重建索引"：词法 + 向量 */
  async rebuild(onProgress: (p: IndexProgress) => void): Promise<void> {
    const service = this.service;
    if (!service) return;
    const generation = this.generation;
    this.building = true;
    try {
      await service.build((p) => {
        if (generation === this.generation) onProgress({ ...p, phase: "lexical" });
      });
    } finally {
      if (generation === this.generation) this.building = false;
    }
    if (generation !== this.generation) return;
    await this.buildVectorsSafe(onProgress);
  }

  /** 设置页"重建向量索引"（仅处理缺失/模型不一致的 chunk） */
  async rebuildVectors(onProgress: (p: IndexProgress) => void): Promise<void> {
    await this.buildVectorsSafe(onProgress);
  }

  clearVectors(): void {
    this.service?.clearVectors();
  }

  /** 增量变更合并：防抖后逐文件重建/删除 */
  private enqueueChange(
    relPath: string,
    workspace: WorkspaceService,
    onProgress: (p: IndexProgress) => void,
  ): void {
    this.pending.add(relPath);
    if (this.changeTimer) clearTimeout(this.changeTimer);
    this.changeTimer = setTimeout(() => {
      this.changeTimer = null;
      void this.flushChanges(workspace, onProgress);
    }, CHANGE_DEBOUNCE_MS);
  }

  private async flushChanges(
    workspace: WorkspaceService,
    onProgress: (p: IndexProgress) => void,
  ): Promise<void> {
    const service = this.service;
    if (!service) return;
    const generation = this.generation;
    const paths = [...this.pending];
    this.pending.clear();
    for (const relPath of paths) {
      if (generation !== this.generation) return;
      const meta = await workspace.fileMeta(relPath);
      if (!meta.exists || !languageByPath(relPath)) {
        service.removeFile(relPath);
        continue;
      }
      try {
        await service.rebuildFile(relPath, meta.mtime, meta.size);
      } catch {
        /* 单文件失败不影响其它文件；下次变更/重建会再尝试 */
      }
    }
    if (generation !== this.generation) return;
    if (paths.length > 0) {
      onProgress({
        done: paths.length,
        total: paths.length,
        current: `已增量更新 ${paths.length} 个文件`,
        skipped: 0,
        phase: "lexical",
      });
      this.scheduleVectors(onProgress);
    }
  }

  private scheduleVectors(onProgress: (p: IndexProgress) => void): void {
    if (!this.getEmbedder()) return;
    if (this.vectorTimer) clearTimeout(this.vectorTimer);
    this.vectorTimer = setTimeout(() => {
      this.vectorTimer = null;
      void this.buildVectorsSafe(onProgress);
    }, VECTOR_DEBOUNCE_MS);
  }

  private async buildVectorsSafe(onProgress: (p: IndexProgress) => void): Promise<void> {
    const service = this.service;
    if (!service || !this.getEmbedder()) return;
    const generation = this.generation;
    const run = ++this.vectorRun;
    this.buildingVectors = true;
    try {
      await service.buildVectors((p) => {
        if (generation === this.generation && run === this.vectorRun) onProgress(p);
      });
    } catch (err) {
      if (generation === this.generation && run === this.vectorRun) {
        onProgress({
          done: 0,
          total: 0,
          current: "",
          skipped: 0,
          phase: "vector",
          error: (err as Error).message,
        });
      }
    } finally {
      if (generation === this.generation && run === this.vectorRun) this.buildingVectors = false;
    }
  }

  close(): void {
    this.generation += 1;
    this.vectorRun += 1;
    if (this.changeTimer) clearTimeout(this.changeTimer);
    if (this.vectorTimer) clearTimeout(this.vectorTimer);
    this.changeTimer = null;
    this.vectorTimer = null;
    this.pending.clear();
    this.stopWatch?.();
    this.stopWatch = null;
    this.db?.close();
    this.db = null;
    this.service = null;
    this.dbPath = "";
    this.building = false;
    this.buildingVectors = false;
  }
}
