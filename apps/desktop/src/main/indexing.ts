/**
 * IndexRuntime —— 索引服务生命周期（词法建库 + 后台向量回填 + 进度事件）。
 */
import path from "node:path";
import { createHash } from "node:crypto";
import {
  IndexService,
  openDb,
  type Db,
  type EmbeddingProvider,
  type IndexFileSource,
  type IndexProgress,
} from "@guanzhao/indexer";
import type { WorkspaceService } from "./workspace";

export class IndexRuntime {
  private db: Db | null = null;
  private service: IndexService | null = null;
  private building = false;
  private buildingVectors = false;
  private generation = 0;
  private vectorRun = 0;

  constructor(private getEmbedder: () => EmbeddingProvider | null = () => null) {}

  dbPath = "";

  /** 打开工作区时调用：建库 → 词法全量构建 → 后台向量回填 */
  async attach(
    workspace: WorkspaceService,
    userDataDir: string,
    onProgress: (p: IndexProgress) => void,
  ): Promise<void> {
    this.close();
    const generation = ++this.generation;
    const rootPath = workspace.rootPath;
    if (!rootPath) return;
    const dbDir = path.join(userDataDir, "index");
    const dbPath = path.join(dbDir, `${createHash("sha1").update(rootPath).digest("hex").slice(0, 16)}.db`);
    const { mkdirSync } = await import("node:fs");
    mkdirSync(dbDir, { recursive: true });

    this.db = openDb(dbPath);
    const source: IndexFileSource = {
      listFiles: () => workspace.listSourceFiles(),
      readFile: (rel) => workspace.readFile(rel).then((d) => d.text),
    };
    this.service = new IndexService(this.db, source, this.getEmbedder);
    this.dbPath = dbPath;

    this.building = true;
    try {
      await this.service.build((p) => onProgress({ ...p, phase: "lexical" }));
    } finally {
      this.building = false;
    }
    if (generation !== this.generation) return;
    // 向量回填可能耗时/依赖网络：后台进行，不阻塞 MCP 配置与阅读
    void this.buildVectorsSafe(onProgress);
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
    if (!this.service) return;
    this.building = true;
    try {
      await this.service.build((p) => onProgress({ ...p, phase: "lexical" }));
    } finally {
      this.building = false;
    }
    await this.buildVectorsSafe(onProgress);
  }

  /** 设置页"重建向量索引"（仅处理缺失/模型不一致的 chunk） */
  async rebuildVectors(onProgress: (p: IndexProgress) => void): Promise<void> {
    await this.buildVectorsSafe(onProgress);
  }

  clearVectors(): void {
    this.service?.clearVectors();
  }

  private async buildVectorsSafe(onProgress: (p: IndexProgress) => void): Promise<void> {
    const service = this.service;
    if (!service || !this.getEmbedder()) return;
    const run = ++this.vectorRun;
    this.buildingVectors = true;
    try {
      await service.buildVectors(onProgress);
    } catch (err) {
      if (run === this.vectorRun) {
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
      if (run === this.vectorRun) this.buildingVectors = false;
    }
  }

  close(): void {
    this.generation += 1;
    this.vectorRun += 1;
    this.db?.close();
    this.db = null;
    this.service = null;
    this.dbPath = "";
    this.buildingVectors = false;
  }
}
