/**
 * 渲染层会话状态：新对话 / 恢复历史会话（不触碰 DOM 与 IPC）。
 */
import { beforeEach, describe, expect, it } from "vitest";
import { useApp } from "../src/renderer/src/stores";

beforeEach(() => {
  useApp.setState({
    streaming: false,
    messages: [],
    currentSessionId: null,
    lastError: null,
  });
});

describe("会话状态", () => {
  it("newConversation 清空消息与会话 id", () => {
    useApp.setState({
      currentSessionId: "s1",
      messages: [{ role: "user", content: "hi" }],
    });
    useApp.getState().newConversation();
    expect(useApp.getState().currentSessionId).toBeNull();
    expect(useApp.getState().messages).toEqual([]);
  });

  it("resumeSession 恢复历史消息并绑定会话 id", () => {
    const messages = [
      { role: "user" as const, content: "问" },
      { role: "assistant" as const, content: "答" },
    ];
    useApp.getState().resumeSession("restored", messages);
    expect(useApp.getState().currentSessionId).toBe("restored");
    expect(useApp.getState().messages).toEqual(messages);
  });

  it("生成中不允许切换会话", () => {
    useApp.setState({ streaming: true, currentSessionId: "keep" });
    useApp.getState().resumeSession("other", [{ role: "user", content: "x" }]);
    expect(useApp.getState().currentSessionId).toBe("keep");
  });
});
