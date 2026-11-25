/**
 * NotesStore：项目侧持久化、CRUD、范围相交与路径防护。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NotesStore } from "../src/main/notes-store";

let root: string;
let store: NotesStore;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "gz-notes-"));
  store = new NotesStore();
  store.attach(root);
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("NotesStore", () => {
  it("创建并按项目侧文件持久化", () => {
    const note = store.create({
      anchor: { path: "src/a.ts", startLine: 2, endLine: 4 },
      title: "入口函数",
      body: "这里负责初始化",
      tags: ["架构", " 架构 ", ""],
    });
    expect(note.id).toBeTruthy();
    expect(note.tags).toEqual(["架构"]);

    const file = path.join(root, ".guanzhao", "notes.json");
    expect(fs.existsSync(file)).toBe(true);
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(raw.version).toBe(1);
    expect(raw.notes[0].title).toBe("入口函数");

    // 重新加载仍可见
    const fresh = new NotesStore();
    fresh.attach(root);
    expect(fresh.get(note.id)?.body).toBe("这里负责初始化");
  });

  it("更新标题/标签，anchor=null 转为项目级", () => {
    const note = store.create({
      anchor: { path: "src/a.ts", startLine: 2, endLine: 4 },
      title: "旧标题",
      body: "x",
    });
    const updated = store.update(note.id, {
      title: "新标题",
      tags: ["t1", "t2"],
      anchor: null,
      question: "为什么？",
      answer: "因为…",
    });
    expect(updated.title).toBe("新标题");
    expect(updated.tags).toEqual(["t1", "t2"]);
    expect(updated.anchor).toBeUndefined();
    expect(updated.question).toBe("为什么？");
    expect(updated.updatedAt).toBeGreaterThanOrEqual(note.updatedAt);
  });

  it("notesForRange 仅返回相交锚点", () => {
    store.create({ anchor: { path: "src/a.ts", startLine: 1, endLine: 3 }, title: "A", body: "" });
    store.create({ anchor: { path: "src/a.ts", startLine: 10, endLine: 12 }, title: "B", body: "" });
    store.create({ anchor: { path: "src/b.ts", startLine: 1, endLine: 2 }, title: "C", body: "" });

    const hits = store.notesForRange("src/a.ts", 3, 11);
    expect(hits.map((n) => n.title).sort()).toEqual(["A", "B"]);
  });

  it("拒绝越界锚点与未打开工作区", () => {
    expect(() =>
      store.create({ anchor: { path: "../escape.ts", startLine: 0, endLine: 1 }, title: "x", body: "" }),
    ).toThrow(/越界|相对路径/);

    const detached = new NotesStore();
    expect(() => detached.create({ title: "x", body: "" })).toThrow(/工作区未打开/);
  });

  it("删除后落盘", () => {
    const note = store.create({ title: "临时", body: "" });
    store.remove(note.id);
    expect(store.get(note.id)).toBeNull();
    const fresh = new NotesStore();
    fresh.attach(root);
    expect(fresh.list()).toHaveLength(0);
  });
});
