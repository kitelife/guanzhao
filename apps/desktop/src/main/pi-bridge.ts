/**
 * PiBridge —— pi --mode rpc 子进程编排（设计文档 5.7 / ADR-6）。
 * 本模块是应用内唯一接触 Pi API 的地方（隔离上游变更）。
 */
import { RpcClient } from "@earendil-works/pi-coding-agent";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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
  /** 回答规范文件（pi --append-system-prompt，见 prompt-spec.ts） */
  promptSpecPath?: string;
  /** MCP 只读工具桥（设计文档 5.7）：注册 guanzhao-code server 到 pi 的 mcp.json */
  mcp?: {
    /** 打包后的 MCP server 入口（out/mcp-server.mjs） */
    serverScript: string;
    indexDb: string;
    workspaceRoot: string;
  };
}

/**
 * 合并写入 pi 用户级 MCP 配置（~/.pi/agent/mcp.json），与其他 MCP 客户端同惯例。
 * 幂等：同名 entry 原地更新，不破坏其他 server 配置。
 */
export function ensureMcpEntry(opts: NonNullable<PiBridgeOptions["mcp"]>): void {
  const dir = path.join(os.homedir(), ".pi", "agent");
  const file = path.join(dir, "mcp.json");
  let config: { mcpServers?: Record<string, unknown> } = {};
  try {
    config = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    /* 文件不存在或损坏时重建 */
  }
  config.mcpServers = {
    ...(config.mcpServers ?? {}),
    "guanzhao-code": {
      command: process.execPath,
      args: [opts.serverScript],
      env: {
        // 打包后 execPath 是 Electron 二进制：以纯 Node 模式运行 MCP server
        ELECTRON_RUN_AS_NODE: "1",
        GUANZHAO_INDEX_DB: opts.indexDb,
        GUANZHAO_WORKSPACE: opts.workspaceRoot,
      },
      description:
        "当前代码库的只读代码工具：search_code 混合检索、get_symbols 文件符号大纲、read_scope 按行精读、project_info 索引状态",
    },
  };
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(config, null, 2));
}

export class PiBridge {
  private client: RpcClient | null = null;
  private listeners = new Set<(e: ChatStreamEvent) => void>();
  private restarts = 0;
  private disposed = false;
  private currentSessionId = "default";
  /** 当前 pi 进程已切换到的应用会话（用于多轮复用 / 新会话隔离） */
  private activeAppSessionId: string | null = null;
  private activeSessionFile: string | null = null;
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

  /** 工作区就绪后配置 MCP 工具桥（index db 路径确定后调用） */
  configureMcp(opts: NonNullable<PiBridgeOptions["mcp"]>): void {
    this.opts = { ...this.opts, mcp: opts };
  }

  get sessionDir(): string {
    return this.opts.sessionDir;
  }

  /** 当前 pi 进程实际使用的会话文件（prompt 后落库，供完整回放） */
  async currentSessionFile(): Promise<string | null> {
    if (!this.client) return this.activeSessionFile;
    try {
      const state = await this.client.getState();
      this.activeSessionFile = state.sessionFile ?? this.activeSessionFile;
    } catch {
      /* 进程不可用时退回缓存值 */
    }
    return this.activeSessionFile;
  }

  async setSessionName(sessionId: string, name: string): Promise<void> {
    if (this.currentSessionId !== sessionId) return;
    try {
      await this.client?.setSessionName(name.slice(0, 80));
    } catch {
      /* 命名失败不影响对话 */
    }
  }

  /**
   * 确保 pi 进程处于指定应用会话：
   * - 同一会话且已有文件 → 复用（多轮对话）
   * - 已知 pi 会话路径 → switchSession（继续历史会话）
   * - 否则 → newSession（新建应用会话从干净上下文开始）
   */
  private async ensureSession(
    client: RpcClient,
    appSessionId: string,
    existingPath?: string,
  ): Promise<void> {
    if (this.activeAppSessionId === appSessionId) return;
    if (existingPath) {
      try {
        const res = await client.switchSession(existingPath);
        if (!res.cancelled) {
          this.activeAppSessionId = appSessionId;
          this.activeSessionFile = existingPath;
          return;
        }
      } catch {
        /* 路径失效：退回新会话 */
      }
    }
    await client.newSession();
    this.activeAppSessionId = appSessionId;
    const state = await client.getState();
    this.activeSessionFile = state.sessionFile ?? null;
  }

  async start(): Promise<void> {
    if (this.disposed) throw new Error("PiBridge 已销毁");
    if (this.opts.mcp) {
      try {
        ensureMcpEntry(this.opts.mcp);
      } catch {
        /* mcp.json 写失败不阻塞对话，工具降级为不可用 */
      }
    }
    const client = new RpcClient({
      cliPath: this.opts.cliPath,
      cwd: process.cwd(),
      provider: this.opts.provider,
      model: this.opts.model,
      args: [
        "--session-dir",
        this.opts.sessionDir,
        ...(this.opts.promptSpecPath ? ["--append-system-prompt", this.opts.promptSpecPath] : []),
      ],
    });
    client.onEvent((event) => {
      const translated = this.translate(event as unknown as PiJsonEvent);
      if (translated) this.emit(translated);
    });
    await client.start();
    this.client = client;
    this.restarts = 0;
    this.activeAppSessionId = null;
    this.activeSessionFile = null;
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

  /** 发起提问；existingPath 用于继续历史会话（多轮由 activeAppSessionId 自动复用） */
  async prompt(message: string, sessionId = "default", existingPath?: string): Promise<string> {
    this.currentSessionId = sessionId;
    const client = await this.ensureClient();
    try {
      await this.ensureSession(client, sessionId, existingPath);
      const disposition = await client.prompt(message);
      return String(disposition);
    } catch (err) {
      // 进程崩溃类错误：一次重启重试
      if (this.restarts < 1) {
        this.restarts += 1;
        this.client = null;
        this.activeAppSessionId = null;
        this.activeSessionFile = null;
        const c2 = await this.ensureClient();
        await this.ensureSession(c2, sessionId, existingPath);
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
