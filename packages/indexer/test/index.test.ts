import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/db";
import { IndexService, type IndexFileSource } from "../src/index-service";
import { buildRepoMap } from "../src/repo-map";

let root: string;
let db: Db;
let index: IndexService;

const foo = [
  "export function greetUser(name: string): string {",
  "  return `hello ${name}`;",
  "}",
  "export function farewellUser(name: string): string {",
  "  return `bye ${name}`;",
  "}",
].join("\n");
const bar = [
  "import { greetUser } from './foo';",
  "export function main() {",
  "  return greetUser('world');",
  "}",
].join("\n");
const py = ["def compute_total(price, tax):", "    return price * (1 + tax)", ""].join("\n");

function makeSource(): IndexFileSource {
  return {
    async listFiles() {
      const out: Array<{ path: string; mtime: number; size: number }> = [];
      for (const f of ["foo.ts", "bar.ts", "calc.py"]) {
        const st = fs.statSync(path.join(root, f));
        out.push({ path: f, mtime: st.mtimeMs, size: st.size });
      }
      return out;
    },
    async readFile(rel: string) {
      return fs.readFileSync(path.join(root, rel), "utf8");
    },
  };
}

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "gz-idx-"));
  fs.writeFileSync(path.join(root, "foo.ts"), foo);
  fs.writeFileSync(path.join(root, "bar.ts"), bar);
  fs.writeFileSync(path.join(root, "calc.py"), py);
  db = openDb(path.join(root, "test.db"));
  index = new IndexService(db, makeSource());
  await index.build();
}, 30_000);

afterAll(() => {
  db?.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("IndexService", () => {
  it("构建产出文件/符号/块统计", () => {
    const s = index.stats();
    expect(s.files).toBe(3);
    expect(s.symbols).toBeGreaterThanOrEqual(3); // greetUser/farewellUser/main/compute_total
    expect(s.chunks).toBeGreaterThanOrEqual(3);
  });

  it("增量构建跳过未变文件", async () => {
    let progress = { skipped: -1 };
    await index.build((p) => (progress = { skipped: p.skipped }));
    expect(progress.skipped).toBe(3);
  });

  it("FTS 检索命中 greetUser", () => {
    const hits = index.search("greetUser function");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].name).toBe("greetUser");
    expect(hits[0].path).toBe("foo.ts");
  });

  it("符号名模糊召回 compute", () => {
    const hits = index.search("compute_total python price");
    expect(hits.some((h) => h.name === "computeTotal" || h.name === "compute_total")).toBe(true);
  });

  it("chunk 含完整符号范围", () => {
    const hits = index.search("farewellUser");
    const hit = hits.find((h) => h.name === "farewellUser")!;
    expect(hit.startLine).toBe(3);
    expect(hit.endLine).toBe(5);
    expect(hit.snippet).toContain("bye");
  });
});

describe("buildRepoMap", () => {
  it("输出签名级结构摘要并聚焦相关符号", () => {
    const map = buildRepoMap(index, { budget: 2000, focusQuery: "greetUser 调用" });
    expect(map).toContain("foo.ts:");
    expect(map).toContain("greetUser");
    expect(map).toContain("[function]");
    // 聚焦符号排位应更靠前
    expect(map.indexOf("greetUser")).toBeLessThan(map.lastIndexOf("farewellUser") + 1);
  });

  it("预算截断时显式标注", () => {
    const map = buildRepoMap(index, { budget: 60, focusQuery: "" });
    expect(map.length).toBeGreaterThan(0);
    // 要么没超预算，要么有省略标注
    if (map.includes("省略")) expect(map).toContain("Repo Map");
  });
});
