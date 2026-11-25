/**
 * RepoMap：不再对每个符号发 FTS/LIKE 检索（旧实现 400 次全表扫描），
 * 改用 countMentions + revision 缓存。
 */
import { describe, expect, it } from "vitest";
import type { IndexService } from "../src/index-service";
import { buildRepoMap } from "../src/repo-map";

const symbols = [
  { id: "1", path: "a.ts", kind: "function", name: "greetUser", signature: "function greetUser()", startLine: 0, endLine: 2 },
  { id: "2", path: "a.ts", kind: "function", name: "helper", signature: "function helper()", startLine: 3, endLine: 5 },
  { id: "3", path: "b.ts", kind: "class", name: "Service", signature: "class Service", startLine: 0, endLine: 40 },
];

function fakeIndex(): { index: IndexService; calls: () => number; bump: () => void } {
  let mentions = 0;
  let revision = 1;
  const index = {
    get revision() {
      return revision;
    },
    allSymbolsFlat: () => symbols,
    countMentions: (name: string) => {
      mentions += 1;
      return name === "helper" ? 9 : 1;
    },
    // 旧实现会走这里；一旦调用说明又退回了全表检索
    search: () => {
      throw new Error("RepoMap 不应调用 index.search()");
    },
  } as unknown as IndexService;
  return {
    index,
    calls: () => mentions,
    bump: () => {
      revision += 1;
    },
  };
}

describe("buildRepoMap", () => {
  it("按引用度排序且不调用全表检索", () => {
    const { index } = fakeIndex();
    const map = buildRepoMap(index, { budget: 2000, focusQuery: "" });
    expect(map).toContain("a.ts:");
    expect(map).toContain("helper");
    expect(map).toContain("[class] class Service");
  });

  it("同一 revision 下命中缓存，revision 变化后重算", () => {
    const { index, calls, bump } = fakeIndex();
    buildRepoMap(index, { budget: 2000, focusQuery: "helper" });
    const first = calls();
    buildRepoMap(index, { budget: 2000, focusQuery: "helper" });
    expect(calls()).toBe(first);
    bump();
    buildRepoMap(index, { budget: 2000, focusQuery: "helper" });
    expect(calls()).toBeGreaterThan(first);
  });

  it("聚焦查询提升命中符号权重", () => {
    const { index } = fakeIndex();
    const map = buildRepoMap(index, { budget: 2000, focusQuery: "greetUser" });
    expect(map.indexOf("greetUser")).toBeLessThan(map.indexOf("Service"));
  });
});
