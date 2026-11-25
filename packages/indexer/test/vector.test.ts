/**
 * 向量索引：列迁移、后台回填、余弦召回、RRF 融合与清空降级。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/db";
import { IndexService, type EmbeddingProvider, type IndexFileSource } from "../src/index-service";

const alpha = "export function alphaHandler() {\n  return 'alpha';\n}\n";
const beta = "export function betaHandler() {\n  return 'beta';\n}\n";

let root: string;
let db: Db;

function source(): IndexFileSource {
  return {
    async listFiles() {
      return ["alpha.ts", "beta.ts"].map((f) => {
        const st = fs.statSync(path.join(root, f));
        return { path: f, mtime: st.mtimeMs, size: st.size };
      });
    },
    async readFile(rel) {
      return fs.readFileSync(path.join(root, rel), "utf8");
    },
  };
}

function fakeProvider(model = "fake-2d"): EmbeddingProvider {
  return {
    model,
    batchSize: 1,
    async embed(texts) {
      return texts.map((t) => {
        if (t.includes("alpha") || t.includes("semantic-probe")) return new Float32Array([1, 0]);
        if (t.includes("beta")) return new Float32Array([0, 1]);
        return new Float32Array([0.5, 0.5]);
      });
    },
  };
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "gz-vec-"));
  fs.writeFileSync(path.join(root, "alpha.ts"), alpha);
  fs.writeFileSync(path.join(root, "beta.ts"), beta);
  db = openDb(path.join(root, "test.db"));
});

afterEach(() => {
  db?.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("向量索引", () => {
  it("老库迁移补齐 embedding 列", () => {
    const legacy = path.join(root, "legacy.db");
    const raw = new DatabaseSync(legacy);
    raw.exec(
      `CREATE TABLE chunk (
        id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT NOT NULL, symbol_id TEXT,
        name TEXT, signature TEXT, start_line INTEGER NOT NULL, end_line INTEGER NOT NULL,
        content TEXT NOT NULL, token_est INTEGER NOT NULL DEFAULT 0
      )`,
    );
    raw.close();
    const migrated = openDb(legacy);
    const cols = (migrated.prepare("PRAGMA table_info(chunk)").all() as Array<{ name: string }>).map(
      (c) => c.name,
    );
    expect(cols).toContain("embedding");
    expect(cols).toContain("embedding_model");
    migrated.close();
  });

  it("后台回填向量并支持语义召回（词法未命中也能命中）", async () => {
    let provider: EmbeddingProvider | null = fakeProvider();
    const index = new IndexService(db, source(), () => provider);
    await index.build();
    const before = index.stats();
    expect(before.vectors).toBe(0);

    const progress: Array<{ done: number; phase?: string }> = [];
    await index.buildVectors((p) => progress.push({ done: p.done, phase: p.phase }));
    expect(index.stats().vectors).toBeGreaterThan(0);
    expect(progress.some((p) => p.phase === "vector")).toBe(true);

    // 纯词法对 semantic-probe 无结果；向量将其映射到 alpha
    expect(index.search("semantic-probe")).toHaveLength(0);
    const hits = await index.searchAsync("semantic-probe", 5);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].path).toBe("alpha.ts");
    expect(hits[0].source).toBe("vector");

    // 词法+向量同时命中时标记 hybrid
    const fused = await index.searchAsync("alphaHandler", 5);
    expect(fused[0].source).toBe("hybrid");
  });

  it("模型变更触发重新回填；清空后降级词法", async () => {
    let provider: EmbeddingProvider | null = fakeProvider();
    const index = new IndexService(db, source(), () => provider);
    await index.build();
    await index.buildVectors();
    const count = index.stats().vectors;
    expect(count).toBeGreaterThan(0);

    provider = fakeProvider("fake-2d-v2");
    await index.buildVectors();
    expect(index.stats().vectors).toBe(count);

    index.clearVectors();
    expect(index.stats().vectors).toBe(0);
    const hits = await index.searchAsync("alphaHandler", 5);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].path).toBe("alpha.ts");
    expect(hits[0].source).not.toBe("vector");
  });

  it("无 embedder 时 searchAsync 等价词法检索", async () => {
    const index = new IndexService(db, source(), () => null);
    await index.build();
    const hits = await index.searchAsync("alphaHandler", 5);
    expect(hits[0].path).toBe("alpha.ts");
    expect(hits[0].source).not.toBe("vector");
  });
});
