/**
 * ChatStore：会话索引只建一次、pi 路径回填与消息顺序。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ChatStore } from "../src/main/chat-store";

let dir: string;
let store: ChatStore;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "gz-chat-"));
  store = new ChatStore(path.join(dir, "chat.db"));
});

afterEach(() => {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("ChatStore", () => {
  it("ensureSession 不覆盖首问标题，路径可回填", () => {
    store.ensureSession("s1", "ws", "第一问");
    store.setPiSessionPath("s1", "/tmp/pi/s1.jsonl");
    store.ensureSession("s1", "ws", "第二问（不应覆盖）");

    const sessions = store.listSessions("ws");
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ id: "s1", title: "第一问" });
    expect(store.getPiSessionPath("s1")).toBe("/tmp/pi/s1.jsonl");
  });

  it("消息按写入顺序返回", () => {
    store.ensureSession("s2", "ws", "Q");
    store.addMessage({ id: "m1", sessionId: "s2", role: "user", content: "问", scopeJson: "{}" });
    store.addMessage({ id: "m2", sessionId: "s2", role: "assistant", content: "答" });
    const messages = store.listMessages("s2");
    expect(messages.map((m) => m.content)).toEqual(["问", "答"]);
    expect(messages[0].scopeJson).toBe("{}");
  });
});
