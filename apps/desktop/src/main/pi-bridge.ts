/**
 * PiBridge —— pi --mode rpc 子进程编排（设计文档 5.7 / ADR-6）。
 * 本模块是应用内唯一接触 Pi API 的地方（隔离上游变更）。
 */
import { RpcClient } from "@earendil-works/pi-coding-agent";
import type { ChatStreamEvent } from "@guanzhao/protocol";

/** 与 Pi 会话事件结构解耦的最小事件面（只取用到的字段） */
interface PiJsonEvent {
  type: string;
  assistantMessageEvent?: { type: string; delta?: string; text?: string };
  toolName?: string;
  aborted?: boolean;
  isError?: boolean;
}

export interface PiBridgeOptions {
  /** pi CLI 入口（默认由 RpcClient 在 pi-coding-agent 包内解析） */
  cliPath?: string;
  /** 会话持久化目录（--session-dir） */
  sessionDir: string;
  provider?: string;
  model?: string;
}

export class PiBridge {
  private client: RpcClient | null = null;
  private listeners = new Set<(e: ChatStreamEvent) => void>();
  private restarts = 0;
  private disposed = false;
  private currentSessionId = "default";
  private opts: PiBridgeOptions;

  constructor(opts: PiBridgeOptions) {
    this.opts = opts;
  }

  private translate(event: PiJsonEvent): ChatStreamEvent | null {
    const sid = this.currentSessionId;
    if (event.type === "message_update" && event.assistantMessageEvent?.type === "text_delta") {
      return { kind: "text_delta", sessionId: sid, delta: event.assistantMessageEvent.delta ?? "" };
    }
    if (event.type === "tool_execution_start") {
      return { kind: "tool_start", sessionId: sid, toolName: event.toolName ?? "tool" };
    }
    if (event.type === "tool_execution_end") {
      return {
        kind: "tool_end",
        sessionId: sid,
        toolName: event.toolName ?? "tool",
        ok: !event.isError,
      };
    }
    if (event.type === "agent_settled") {
      return { kind: "settled", sessionId: sid, aborted: event.aborted ?? false };
    }
    return null;
  }

  private emit(e: ChatStreamEvent): void {
    for (const l of this.listeners) l(e);
  }

  async start(): Promise<void> {
    if (this.disposed) throw new Error("PiBridge 已销毁");
    const client = new RpcClient({
      cliPath: this.opts.cliPath,
      cwd: process.cwd(),
      provider: this.opts.provider,
      model: this.opts.model,
      args: ["--session-dir", this.opts.sessionDir],
    });
    client.onEvent((event) => {
      const translated = this.translate(event as unknown as PiJsonEvent);
      if (translated) this.emit(translated);
    });
    await client.start();
    this.client = client;
    this.restarts = 0;
  }

  private async ensureClient(): Promise<RpcClient> {
    if (!this.client) {
      try {
        await this.start();
      } catch (err) {
        this.emit({
          kind: "error",
          sessionId: this.currentSessionId,
          message: `pi 启动失败：${(err as Error).message}（请确认已安装 pi：curl -fsSL https://pi.dev/install.sh | sh）`,
        });
        throw err;
      }
    }
    return this.client!;
  }

  /** 发起提问；返回 prompt disposition */
  async prompt(message: string, sessionId = "default"): Promise<string> {
    this.currentSessionId = sessionId;
    const client = await this.ensureClient();
    try {
      const disposition = await client.prompt(message);
      return String(disposition);
    } catch (err) {
      // 进程崩溃类错误：一次重启重试
      if (this.restarts < 1) {
        this.restarts += 1;
        this.client = null;
        const c2 = await this.ensureClient();
        return String(await c2.prompt(message));
      }
      this.emit({
        kind: "error",
        sessionId,
        message: `prompt 失败：${(err as Error).message}`,
      });
      throw err;
    }
  }

  async steer(sessionId: string, message: string): Promise<"queued" | "handled"> {
    void sessionId;
    const client = await this.ensureClient();
    const disp = await client.steer(message);
    return disp === "handled" ? "handled" : "queued";
  }

  async abort(sessionId: string): Promise<void> {
    void sessionId;
    await this.client?.abort();
  }

  onEvent(cb: (e: ChatStreamEvent) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  dispose(): void {
    this.disposed = true;
    this.client = null;
    this.listeners.clear();
  }
}
