/**
 * 索引增量正确性：文件删除清理、旧文件不可被检索命中、中文检索召回。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { IndexService, openDb, type Db, type IndexFileSource } from "../src/index";

let root: string;
let db: Db;
let index: IndexService;
let files: string[];

const TS = [
  "// 用户校验逻辑：检查登录态",
  "export function verifyUser(userId: string): boolean {",
  "  return userId.length > 0;",
  "}",
].join("\n");
const OTHER = ["export function helper() {", "  return 1;", "}", ""].join("\n");

function makeSource(): IndexFileSource {
  return {
    async listFiles() {
      return files.map((f) => {
        const st = fs.statSync(path.join(root, f));
        return { path: f, mtime: st.mtimeMs, size: st.size };
      });
    },
    async readFile(rel: string) {
      return fs.readFileSync(path.join(root, rel), "utf8");
    },
  };
}

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "gz-inc-"));
  fs.writeFileSync(path.join(root, "auth.ts"), TS);
  fs.writeFileSync(path.join(root, "helper.ts"), OTHER);
  files = ["auth.ts", "helper.ts"];
  db = openDb(path.join(root, "test.db"));
  index = new IndexService(db, makeSource());
  await index.build();
}, 30_000);

afterAll(() => {
  db?.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("索引增量", () => {
  it("删除的文件在下次 build 后被清理，不再命中检索", async () => {
    expect(index.search("helper").some((h) => h.path === "helper.ts")).toBe(true);

    fs.rmSync(path.join(root, "helper.ts"));
    files = ["auth.ts"];
    await index.build();

    expect(index.stats().files).toBe(1);
    expect(index.search("helper").every((h) => h.path !== "helper.ts")).toBe(true);
  });

  it("removeFile 立即清理单个文件（文件监听删除分支）", async () => {
    index.removeFile("auth.ts");
    expect(index.stats().files).toBe(0);
    expect(index.search("verifyUser")).toHaveLength(0);
  });

  it("中文提问可命中中文注释（CJK bigram）", async () => {
    await index.rebuildFile("auth.ts", 0, fs.statSync(path.join(root, "auth.ts")).size);
    const hits = index.search("用户校验逻辑");
    expect(hits.some((h) => h.path === "auth.ts" && h.name === "verifyUser")).toBe(true);
  });

  it(">2MB 文件不进入索引", async () => {
    const big = "// 大文件\n".repeat(300_000); // > 2MB
    fs.writeFileSync(path.join(root, "big.ts"), big);
    files = ["auth.ts", "big.ts"];
    await index.rebuildFile("big.ts", Date.now(), Buffer.byteLength(big));
    expect(index.stats().files).toBe(1);
    expect(index.search("大文件").every((h) => h.path !== "big.ts")).toBe(true);
  });
});
