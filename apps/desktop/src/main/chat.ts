/**
 * ChatService —— 提问编排：ContextBuilder → PiBridge；事件转发给渲染端。
 * 会话真相源在 pi 侧（JSONL）；本服务把会话索引与快照落到 ChatStore（设计文档 6.1）。
 */
import { randomUUID } from "node:crypto";
import type {
  AskRequest,
  AskResult,
  ChatStreamEvent,
  SessionMeta,
} from "@guanzhao/protocol";
import type { ChatStore, StoredMessage } from "./chat-store";
import { ContextBuilder } from "./context-builder";
import type { PiBridge } from "./pi-bridge";

export class ChatService {
  private unsub: (() => void) | null = null;
  private workspaceId = "";

  constructor(
    private contextBuilder: ContextBuilder,
    private piBridge: PiBridge,
    private store: ChatStore,
    private forward: (e: ChatStreamEvent) => void,
  ) {
    this.unsub = this.piBridge.onEvent((e) => this.forward(e));
  }

  setWorkspaceId(id: string): void {
    this.workspaceId = id;
  }

  async ask(req: AskRequest): Promise<AskResult> {
    const sessionId = req.sessionId ?? randomUUID();
    const { message } = await this.contextBuilder.build(req.scope, req.question);
    this.store.upsertSession(sessionId, this.workspaceId || "default", req.question);
    this.store.addMessage({
      id: `${sessionId}-u-${Date.now()}`,
      sessionId,
      role: "user",
      content: req.question,
      scopeJson: JSON.stringify(req.scope),
      contextJson: message,
    });
    const disposition = await this.piBridge.prompt(message, sessionId);
    return { sessionId, disposition };
  }

  /** 流结束时落库回答快照 */
  saveAssistant(sessionId: string, content: string): void {
    this.store.addMessage({
      id: `${sessionId}-a-${Date.now()}`,
      sessionId,
      role: "assistant",
      content,
    });
  }

  async steer(sessionId: string, message: string): Promise<"queued" | "handled"> {
    return this.piBridge.steer(sessionId, message);
  }

  async abort(sessionId: string): Promise<void> {
    await this.piBridge.abort(sessionId);
  }

  listSessions(): SessionMeta[] {
    return this.store.listSessions(this.workspaceId || "default");
  }

  listMessages(sessionId: string): StoredMessage[] {
    return this.store.listMessages(sessionId);
  }

  /** 供 IPC 层订阅流事件（转发到渲染端） */
  onEvent(cb: (e: ChatStreamEvent) => void): () => void {
    return this.piBridge.onEvent(cb);
  }

  dispose(): void {
    this.unsub?.();
    this.piBridge.dispose();
    this.store.close();
  }
}
