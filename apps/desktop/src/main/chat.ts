/**
 * ChatService —— 提问编排：ContextBuilder → PiBridge；事件转发给渲染端。
 * 会话真相源在 pi 侧（JSONL）；M1 单活动会话，多会话索引为 M2。
 */
import { randomUUID } from "node:crypto";
import type {
  AskRequest,
  AskResult,
  ChatStreamEvent,
  SessionMeta,
} from "@guanzhao/protocol";
import { ContextBuilder } from "./context-builder";
import type { PiBridge } from "./pi-bridge";

export class ChatService {
  private sessions = new Map<string, SessionMeta>();
  private unsub: (() => void) | null = null;

  constructor(
    private contextBuilder: ContextBuilder,
    private piBridge: PiBridge,
    private forward: (e: ChatStreamEvent) => void,
  ) {
    this.unsub = this.piBridge.onEvent((e) => this.forward(e));
  }

  async ask(req: AskRequest): Promise<AskResult> {
    const sessionId = req.sessionId ?? randomUUID();
    if (!this.sessions.has(sessionId)) {
      this.sessions.set(sessionId, {
        id: sessionId,
        title: req.question.slice(0, 40),
        createdAt: Date.now(),
      });
    }
    const { message } = await this.contextBuilder.build(req.scope, req.question);
    const disposition = await this.piBridge.prompt(message, sessionId);
    return { sessionId, disposition };
  }

  async steer(sessionId: string, message: string): Promise<"queued" | "handled"> {
    return this.piBridge.steer(sessionId, message);
  }

  async abort(sessionId: string): Promise<void> {
    await this.piBridge.abort(sessionId);
  }

  listSessions(): SessionMeta[] {
    return [...this.sessions.values()].sort((a, b) => b.createdAt - a.createdAt);
  }

  /** 供 IPC 层订阅流事件（转发到渲染端） */
  onEvent(cb: (e: ChatStreamEvent) => void): () => void {
    return this.piBridge.onEvent(cb);
  }

  dispose(): void {
    this.unsub?.();
    this.piBridge.dispose();
  }
}
