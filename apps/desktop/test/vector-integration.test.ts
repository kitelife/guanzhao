/**
 * 端到端：真实 HTTP embedding 端点 + SQLite 向量回填 + 语义检索融合。
 */
import fs from "node:fs";
import { createServer, type AddressInfo, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { IndexService, openDb, type Db } from "@guanzhao/indexer";
import { HttpEmbedder } from "../src/main/embedding";

let dir: string;
let db: Db;
let server: Server;

const files: Record<string, string> = {
  "alpha.ts": "export function alphaHandler() {\n  return 'alpha';\n}\n",
  "beta.ts": "export function betaHandler() {\n  return 'beta';\n}\n",
};

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "gz-vec-e2e-"));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  db = openDb(path.join(dir, "index.db"));

  server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const input = (JSON.parse(body) as { input: string[] }).input;
    const data = input.map((text, index) => ({
      index,
      embedding:
        text.includes("alpha") || text.includes("semantic-probe") ? [1, 0] : [0, 1],
    }));
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ data }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
});

afterEach(async () => {
  db?.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("向量检索端到端", () => {
  it("HTTP 向量化 → 入库 → 语义召回", async () => {
    const { port } = server.address() as AddressInfo;
    const embedder = new HttpEmbedder({
      endpoint: `http://127.0.0.1:${port}/v1`,
      model: "e2e-model",
      batchSize: 2,
    });
    const index = new IndexService(
      db,
      {
        async listFiles() {
          return Object.keys(files).map((f) => {
            const st = fs.statSync(path.join(dir, f));
            return { path: f, mtime: st.mtimeMs, size: st.size };
          });
        },
        async readFile(rel) {
          return fs.readFileSync(path.join(dir, rel), "utf8");
        },
      },
      () => embedder,
    );

    await index.build();
    await index.buildVectors();
    expect(index.stats().vectors).toBeGreaterThan(0);

    // 词法对 semantic-probe 无命中，语义检索应把它映射到 alpha
    expect(index.search("semantic-probe")).toHaveLength(0);
    const hits = await index.searchAsync("semantic-probe", 5);
    expect(hits[0].path).toBe("alpha.ts");
    expect(["vector", "hybrid"]).toContain(hits[0].source);
  });
});
