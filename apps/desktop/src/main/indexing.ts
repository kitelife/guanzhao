/**
 * IndexRuntime —— 索引服务生命周期（打开项目后台构建、增量更新、进度事件）。
 */
import path from "node:path";
import { createHash } from "node:crypto";
import {
  IndexService,
  openDb,
  type Db,
  type IndexFileSource,
  type IndexProgress,
} from "@guanzhao/indexer";
import type { WorkspaceService } from "./workspace";

export class IndexRuntime {
  private db: Db | null = null;
  private service: IndexService | null = null;
  private building = false;

  /** 打开工作区时调用：建库并触发后台全量构建 */
  async attach(
    workspace: WorkspaceService,
    userDataDir: string,
    onProgress: (p: IndexProgress) => void,
  ): Promise<void> {
    this.close();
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
    this.service = new IndexService(this.db, source);
    this.dbPath = dbPath;

    this.building = true;
    try {
      await this.service.build(onProgress);
    } finally {
      this.building = false;
    }
  }

  dbPath = "";

  get index(): IndexService | null {
    return this.service;
  }

  get isBuilding(): boolean {
    return this.building;
  }

  /** 设置页"重建索引" */
  async rebuild(onProgress: (p: IndexProgress) => void): Promise<void> {
    if (!this.service) return;
    this.building = true;
    try {
      await this.service.build(onProgress);
    } finally {
      this.building = false;
    }
  }

  close(): void {
    this.db?.close();
    this.db = null;
    this.service = null;
    this.dbPath = "";
  }
}
