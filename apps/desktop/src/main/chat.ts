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
  SessionReplay,
} from "@guanzhao/protocol";
import type { ChatStore, StoredMessage } from "./chat-store";
import { ContextBuilder, budgetForWindow } from "./context-builder";
import type { PiBridge } from "./pi-bridge";
import { findSessionFile, replayFromIndex, replaySessionFile, type ParsedSession } from "./session-replay";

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
    const knownPath = this.store.getPiSessionPath(sessionId);
    // 预算按当前模型上下文窗口动态计算（未知窗口时退回默认值）
    const contextWindow = await this.piBridge.contextWindow();
    const { message } = await this.contextBuilder.build(req.scope, req.question, {
      budget: budgetForWindow(contextWindow),
    });
    this.store.ensureSession(sessionId, this.workspaceId || "default", req.question);
    this.store.addMessage({
      id: `${sessionId}-u-${Date.now()}`,
      sessionId,
      role: "user",
      content: req.question,
      scopeJson: JSON.stringify(req.scope),
      contextJson: message,
    });
    const disposition = await this.piBridge.prompt(message, sessionId, knownPath ?? undefined);
    // 记录 pi 侧会话文件，供完整回放；首次提问同步会话标题到 pi
    const piPath = await this.piBridge.currentSessionFile();
    if (piPath) this.store.setPiSessionPath(sessionId, piPath);
    if (!knownPath) void this.piBridge.setSessionName(sessionId, req.question);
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

  /** 完整回放：优先 pi JSONL（含工具/思考/压缩），缺失时用 ChatStore 索引兜底 */
  replay(sessionId: string): SessionReplay {
    const session = this.store.getSession(sessionId);
    const title = session?.title ?? "会话";
    const knownPath = this.store.getPiSessionPath(sessionId);
    const file = findSessionFile(this.piBridge.sessionDir, sessionId, knownPath);
    let parsed: ParsedSession | null = null;
    if (file) {
      try {
        parsed = replaySessionFile(file);
      } catch {
        parsed = null;
      }
    }
    if (parsed && parsed.messages.length > 0) {
      return {
        sessionId,
        title: parsed.title && parsed.title !== "未命名会话" ? parsed.title : title,
        piSessionId: parsed.piSessionId,
        createdAt: parsed.createdAt ?? session?.createdAt,
        messages: parsed.messages,
        usage: parsed.usage,
      };
    }
    const stored = this.store.listMessages(sessionId);
    return replayFromIndex(
      sessionId,
      title,
      stored.map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        createdAt: m.createdAt,
      })),
    );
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
