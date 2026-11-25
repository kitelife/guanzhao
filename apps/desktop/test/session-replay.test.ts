/**
 * pi 会话 JSONL 解析：分支回溯、工具调用/结果、思考、压缩摘要与用量汇总。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findSessionFile, parseSessionJsonl, replayFromIndex } from "../src/main/session-replay";

function line(obj: unknown): string {
  return JSON.stringify(obj);
}

const FIXTURE = [
  line({ type: "session", version: 3, id: "pi-1", timestamp: "2026-01-01T00:00:00.000Z", cwd: "/x" }),
  line({
    type: "message",
    id: "e1",
    parentId: null,
    timestamp: "2026-01-01T00:00:01.000Z",
    message: { role: "user", content: "解释入口函数", timestamp: 1 },
  }),
  line({
    type: "message",
    id: "e2",
    parentId: "e1",
    timestamp: "2026-01-01T00:00:02.000Z",
    message: {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "先看代码" },
        { type: "text", text: "入口在 main" },
        { type: "toolCall", id: "t1", name: "read_scope", arguments: { path: "a.ts" } },
      ],
      provider: "p",
      model: "m",
      usage: { input: 10, output: 5, totalTokens: 15, cost: { total: 0.01 } },
      stopReason: "toolUse",
      timestamp: 2,
    },
  }),
  line({
    type: "message",
    id: "e3",
    parentId: "e2",
    timestamp: "2026-01-01T00:00:03.000Z",
    message: {
      role: "toolResult",
      toolCallId: "t1",
      toolName: "read_scope",
      content: [{ type: "text", text: "file body" }],
      isError: false,
      timestamp: 3,
    },
  }),
  // 分叉：不在最终分支上的条目应被忽略
  line({
    type: "message",
    id: "e3b",
    parentId: "e2",
    timestamp: "2026-01-01T00:00:03.500Z",
    message: { role: "user", content: "另一条分支", timestamp: 3.5 },
  }),
  line({
    type: "compaction",
    id: "e4",
    parentId: "e3",
    timestamp: "2026-01-01T00:00:04.000Z",
    summary: "压缩摘要",
    firstKeptEntryId: "e1",
    tokensBefore: 100,
  }),
  line({
    type: "message",
    id: "e5",
    parentId: "e4",
    timestamp: "2026-01-01T00:00:05.000Z",
    message: {
      role: "assistant",
      content: [{ type: "text", text: "最终结论" }],
      provider: "p",
      model: "m",
      usage: { input: 2, output: 3, totalTokens: 5, cost: { total: 0.02 } },
      stopReason: "stop",
      timestamp: 5,
    },
  }),
  line({
    type: "message",
    id: "e6",
    parentId: "e5",
    timestamp: "2026-01-01T00:00:06.000Z",
    message: { role: "user", content: "继续", timestamp: 6 },
  }),
].join("\n");

describe("parseSessionJsonl", () => {
  it("沿叶子回溯分支并投影消息", () => {
    const parsed = parseSessionJsonl(FIXTURE);
    expect(parsed.piSessionId).toBe("pi-1");
    expect(parsed.title).toBe("解释入口函数");
    expect(parsed.messages.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "toolResult",
      "system",
      "assistant",
      "user",
    ]);
    // 分叉条目被忽略
    expect(parsed.messages.some((m) => m.content === "另一条分支")).toBe(false);
  });

  it("保留思考、工具调用与工具结果", () => {
    const parsed = parseSessionJsonl(FIXTURE);
    const assistant = parsed.messages[1];
    expect(assistant.content).toBe("入口在 main");
    expect(assistant.thinking).toBe("先看代码");
    expect(assistant.toolCalls).toEqual([
      { id: "t1", name: "read_scope", arguments: JSON.stringify({ path: "a.ts" }) },
    ]);
    expect(parsed.messages[2]).toMatchObject({
      role: "toolResult",
      toolName: "read_scope",
      content: "file body",
      isError: false,
    });
  });

  it("压缩摘要作为系统消息，并汇总 usage", () => {
    const parsed = parseSessionJsonl(FIXTURE);
    expect(parsed.messages[3]).toMatchObject({ role: "system", content: "【上下文压缩】压缩摘要" });
    expect(parsed.usage).toEqual({ input: 12, output: 8, total: 20, cost: 0.03 });
  });

  it("session_info 覆盖标题", () => {
    const withInfo = `${FIXTURE}\n${line({
      type: "session_info",
      id: "e7",
      parentId: "e6",
      timestamp: "2026-01-01T00:00:07.000Z",
      name: "自定义会话名",
    })}`;
    expect(parseSessionJsonl(withInfo).title).toBe("自定义会话名");
  });

  it("索引兜底映射", () => {
    const replay = replayFromIndex("s1", "标题", [
      { id: "m1", role: "user", content: "问", createdAt: 1 },
      { id: "m2", role: "assistant", content: "答", createdAt: 2 },
    ]);
    expect(replay.fromIndex).toBe(true);
    expect(replay.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
  });
});

describe("findSessionFile", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "gz-session-"));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("优先已知路径", () => {
    const file = path.join(dir, "known.jsonl");
    fs.writeFileSync(file, FIXTURE);
    expect(findSessionFile(dir, "whatever", file)).toBe(file);
  });

  it("按文件名后缀匹配应用会话 id", () => {
    const file = path.join(dir, "2026-01-01T00-00-00-000Z_sess-abc.jsonl");
    fs.writeFileSync(file, FIXTURE.replace('"id":"pi-1"', '"id":"other"'));
    expect(findSessionFile(dir, "sess-abc")).toBe(file);
  });

  it("按 header id 匹配 pi 会话 id", () => {
    const file = path.join(dir, "weird-name.jsonl");
    fs.writeFileSync(file, FIXTURE);
    expect(findSessionFile(dir, "pi-1")).toBe(file);
  });

  it("找不到时返回 null", () => {
    expect(findSessionFile(dir, "nope")).toBeNull();
  });
});
