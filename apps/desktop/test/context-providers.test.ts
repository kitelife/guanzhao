/**
 * 插件化 ContextProvider：注册表、启停持久化、检索/笔记注入与预算裁剪。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { IndexService } from "@guanzhao/indexer";
import type { TextDocument } from "@guanzhao/protocol";
import { ContextBuilder, budgetForWindow } from "../src/main/context-builder";
import { NotesStore } from "../src/main/notes-store";
import { PreferencesStore } from "../src/main/preferences";
import type { WorkspaceService } from "../src/main/workspace";

const SRC = `export function main() {\n  return helper();\n}\n`;

function fakeWorkspace(text = SRC): WorkspaceService {
  return {
    async readFile(relPath: string): Promise<TextDocument> {
      return { path: relPath, text, language: "typescript", truncated: false };
    },
    async fileVersion() {
      return 1;
    },
  } as unknown as WorkspaceService;
}

function fakeIndex(): IndexService {
  const hits = [
    {
      chunkId: 1,
      path: "src/other.ts",
      name: "helper",
      signature: "function helper()",
      startLine: 0,
      endLine: 2,
      snippet: "export function helper() {}",
      score: 1,
      source: "fts" as const,
    },
  ];
  return {
    search: () => hits,
    searchAsync: async () => hits,
  } as unknown as IndexService;
}

let root: string;
let userData: string;
let notes: NotesStore;
let prefs: PreferencesStore;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "gz-ctx-"));
  userData = fs.mkdtempSync(path.join(os.tmpdir(), "gz-prefs-"));
  notes = new NotesStore();
  notes.attach(root);
  prefs = new PreferencesStore(userData);
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(userData, { recursive: true, force: true });
});

describe("ContextBuilder / ContextProvider", () => {
  it("暴露内置 provider 注册表", () => {
    const builder = new ContextBuilder(fakeWorkspace(), notes, prefs);
    const ids = builder.listProviders().map((p) => p.id);
    expect(ids).toEqual([
      "scope-code",
      "symbol-structure",
      "repo-map",
      "project-files",
      "retrieval",
      "notes",
    ]);
    expect(builder.listProviders().every((p) => p.enabled)).toBe(true);
  });

  it("项目级无索引时降级为文件树摘要", async () => {
    const ws = {
      ...fakeWorkspace(),
      async getTree(relPath: string) {
        if (relPath === ".") {
          return [
            { name: "src", path: "src", kind: "directory" as const },
            { name: "README.md", path: "README.md", kind: "file" as const },
          ];
        }
        if (relPath === "src") {
          return [{ name: "a.ts", path: "src/a.ts", kind: "file" as const }];
        }
        return [];
      },
    } as unknown as WorkspaceService;
    const builder = new ContextBuilder(ws, notes, prefs);
    const built = await builder.build({ type: "project", workspaceId: "w" }, "项目结构");
    expect(built.sections).toContain("project-files");
    expect(built.message).toContain("项目结构（文件列表摘要）");
    expect(built.message).toContain("src/");
    expect(built.message).toContain("README.md");
    expect(built.message).toContain("索引尚未就绪");
  });

  it("文件作用域注入目标代码、混合检索与相关笔记", async () => {
    notes.create({
      anchor: { path: "src/a.ts", startLine: 0, endLine: 2 },
      title: "入口说明",
      body: "main 是程序入口",
      tags: ["架构"],
    });
    const builder = new ContextBuilder(fakeWorkspace(), notes, prefs);
    builder.attachIndex(fakeIndex());

    const built = await builder.build({ type: "file", path: "src/a.ts" }, "入口做了什么？");
    expect(built.sections).toEqual(expect.arrayContaining(["scope:file", "retrieval", "notes"]));
    expect(built.message).toContain("export function main()");
    expect(built.message).toContain("混合检索");
    expect(built.message).toContain("入口说明");
    expect(built.message).toContain("#架构");
    expect(built.message).toContain("## 用户问题");
    expect(built.message).toContain("入口做了什么？");
  });

  it("关闭 notes provider 后不再注入，并持久化到偏好", async () => {
    notes.create({
      anchor: { path: "src/a.ts", startLine: 0, endLine: 2 },
      title: "不该出现",
      body: "x",
    });
    const builder = new ContextBuilder(fakeWorkspace(), notes, prefs);
    const info = builder.setProviderEnabled("notes", false);
    expect(info.find((p) => p.id === "notes")?.enabled).toBe(false);

    const built = await builder.build({ type: "file", path: "src/a.ts" }, "q");
    expect(built.message).not.toContain("不该出现");

    const reloaded = new PreferencesStore(userData);
    expect(reloaded.disabledContextProviders).toEqual(["notes"]);
  });

  it("拒绝未知 provider id", () => {
    const builder = new ContextBuilder(fakeWorkspace(), notes, prefs);
    expect(() => builder.setProviderEnabled("nope", false)).toThrow(/未知/);
  });

  it("超预算时截断并显式标注省略", async () => {
    const longLine = "const x = 1; // ".padEnd(200, "a");
    const big = Array.from({ length: 3000 }, () => longLine).join("\n");
    const builder = new ContextBuilder(fakeWorkspace(big), notes, prefs);
    const built = await builder.build({ type: "file", path: "src/big.ts" }, "大文件？");
    expect(built.tokenEstimate).toBeLessThanOrEqual(24_500);
    expect(built.message).toContain("超预算");
    expect(built.message).toContain("省略");
  });

  it("预算可按模型窗口动态下发（budgetForWindow）", async () => {
    expect(budgetForWindow(null)).toBe(24_000);
    expect(budgetForWindow(200_000)).toBe(100_000);
    expect(budgetForWindow(8_000)).toBe(8_000);

    const longLine = "const x = 1; // ".padEnd(200, "a");
    const big = Array.from({ length: 3000 }, () => longLine).join("\n");
    const builder = new ContextBuilder(fakeWorkspace(big), notes, prefs);
    const built = await builder.build({ type: "file", path: "src/big.ts" }, "大文件？", {
      budget: 4_000,
    });
    expect(built.message).toContain("超预算");
    expect(built.tokenEstimate).toBeLessThanOrEqual(4_200);
  });
});
