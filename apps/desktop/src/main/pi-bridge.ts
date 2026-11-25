/**
 * PiBridge —— pi --mode rpc 子进程编排（设计文档 5.7 / ADR-6）。
 * 本模块是应用内唯一接触 Pi API 的地方（隔离上游变更）。
 *
 * 安全边界（ADR-5）：
 * - 工具面收敛为只读：`--tools read,grep,find,ls` 明确替换默认工具集
 *   （pi 默认是 read/bash/edit/write），并用 `--exclude-tools` 二次兜底；
 * - 子进程 cwd 固定为项目根，避免 pi 的文件工具视图中立在整个磁盘；
 * - cwd / MCP 环境变化时重启子进程，保证不同项目之间不串味。
 */
import { RpcClient } from "@earendil-works/pi-coding-agent";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ChatStreamEvent } from "@guanzhao/protocol";
import { resolvePiRuntime, type PiRuntime } from "./pi-runtime";

/** 与 Pi 会话事件结构解耦的最小事件面（只取用到的字段） */
interface PiJsonEvent {
  type: string;
  assistantMessageEvent?: { type: string; delta?: string; text?: string };
  toolName?: string;
  aborted?: boolean;
  isError?: boolean;
}

/** 只读工具白名单（替换 pi 默认的 read/bash/edit/write） */
export const READ_ONLY_TOOLS = ["read", "grep", "find", "ls"] as const;
/** 显式禁用的危险/执行类工具（含可绕过工具选择的 codemode） */
export const EXCLUDED_TOOLS = ["bash", "powershell", "edit", "write", "codemode"] as const;

export interface PiMcpConfig {
  /** 打包后的 MCP server 入口（out/mcp-server.mjs） */
  serverScript: string;
  /** 共享索引库路径（经 pi 子进程环境变量传递给 MCP server） */
  indexDb: string;
  workspaceRoot: string;
}

export interface PiBridgeOptions {
  /** 会话持久化目录（--session-dir） */
  sessionDir: string;
  /** 应用数据目录（node shim 落盘位置） */
  userDataDir: string;
  provider?: string;
  model?: string;
  /** 回答规范文件（pi --append-system-prompt，见 prompt-spec.ts） */
  promptSpecPath?: string;
  /** 项目根，作为 pi 子进程 cwd（首次提问前由 setWorkspace 注入） */
  workspaceRoot?: string;
  /** MCP 只读工具桥（设计文档 5.7） */
  mcp?: PiMcpConfig;
}

/**
 * 合并写入 pi 用户级 MCP 配置（~/.pi/agent/mcp.json），与其他 MCP 客户端同惯例。
 *
 * 条目保持**项目无关**的静态形态：索引库与工作区根通过 pi 子进程的环境变量
 * （见 buildChildEnv）下发给 MCP server，避免多项目互相覆盖同一全局条目。
 * 幂等：同名 entry 原地更新，不破坏其他 server 配置。
 */
export function ensureMcpEntry(serverScript: string): void {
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
      args: [serverScript],
      env: {
        // 打包后 execPath 是 Electron 二进制：以纯 Node 模式运行 MCP server
        ELECTRON_RUN_AS_NODE: "1",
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
  private runtimeCache: PiRuntime | null = null;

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

  /** 工作区就绪/切换：更新 cwd 与 MCP 环境；已启动的 pi 进程会重启以生效 */
  async setWorkspace(workspace: { rootPath: string; mcp?: PiMcpConfig }): Promise<void> {
    const mcp = workspace.mcp ?? this.opts.mcp;
    const changed = this.opts.workspaceRoot !== workspace.rootPath || !sameMcp(this.opts.mcp, mcp);
    this.opts = { ...this.opts, workspaceRoot: workspace.rootPath, mcp };
    if (mcp) {
      try {
        ensureMcpEntry(mcp.serverScript);
      } catch {
        /* mcp.json 写失败不阻塞对话，工具降级为不可用 */
      }
    }
    if (changed) await this.stopClient();
  }

  get sessionDir(): string {
    return this.opts.sessionDir;
  }

  get running(): boolean {
    return this.client !== null;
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

  /** 当前模型的上下文窗口（供 ContextBuilder 动态预算；不可用时返回 null） */
  async contextWindow(): Promise<number | null> {
    if (!this.client) return null;
    try {
      const state = await this.client.getState();
      const model = state.model as { contextWindow?: number } | undefined;
      const window = model?.contextWindow;
      return typeof window === "number" && window > 0 ? window : null;
    } catch {
      return null;
    }
  }

  async setSessionName(sessionId: string, name: string): Promise<void> {
    if (this.currentSessionId !== sessionId) return;
    try {
      await this.client?.setSessionName(name.slice(0, 80));
    } catch {
      /* 命名失败不影响对话 */
    }
  }

  /** 子进程运行时（node shim + pi CLI 绝对路径），进程内只解析一次 */
  private runtime(): PiRuntime {
    this.runtimeCache ??= resolvePiRuntime(this.opts.userDataDir);
    return this.runtimeCache;
  }

  /** 子进程环境：node shim + 项目级 MCP 上下文 */
  private buildChildEnv(runtime: PiRuntime): Record<string, string> {
    const env: Record<string, string> = { ...runtime.env };
    if (this.opts.mcp) {
      env.GUANZHAO_INDEX_DB = this.opts.mcp.indexDb;
      env.GUANZHAO_WORKSPACE = this.opts.mcp.workspaceRoot;
    }
    return env;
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
    const runtime = this.runtime();
    const cwd = this.opts.workspaceRoot;
    if (!cwd) throw new Error("尚未打开项目，无法启动 pi");
    const client = new RpcClient({
      cliPath: runtime.cliPath,
      cwd,
      provider: this.opts.provider,
      model: this.opts.model,
      env: this.buildChildEnv(runtime),
      args: [
        "--session-dir",
        this.opts.sessionDir,
        ...(this.opts.promptSpecPath ? ["--append-system-prompt", this.opts.promptSpecPath] : []),
        // ADR-5：只读工具面，禁止 shell / 写文件 / 代码执行
        "--tools",
        READ_ONLY_TOOLS.join(","),
        "--exclude-tools",
        EXCLUDED_TOOLS.join(","),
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

  private async stopClient(): Promise<void> {
    const client = this.client;
    const hadSession = this.activeAppSessionId !== null;
    this.client = null;
    this.activeAppSessionId = null;
    this.activeSessionFile = null;
    this.restarts = 0;
    if (!client) return;
    try {
      await client.stop();
    } catch {
      /* 尽力而为 */
    }
    // 进程被主动关闭时不会有 agent_settled：补发一次，避免渲染端卡在“生成中”
    if (hadSession) {
      this.emit({ kind: "settled", sessionId: this.currentSessionId, aborted: true });
    }
  }

  private async ensureClient(): Promise<RpcClient> {
    if (this.client) return this.client;
    try {
      await this.start();
    } catch (err) {
      this.emit({
        kind: "error",
        sessionId: this.currentSessionId,
        message: `pi 启动失败：${(err as Error).message}（请确认已安装 pi 或在设置页检查配置）`,
      });
      throw err;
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
      if (disposition === "handled") {
        // handled 表示本轮不会启动 run，也就不会有 agent_settled：
        // 这里补发 settled，避免渲染端永久停在“生成中”。
        this.emit({ kind: "settled", sessionId, aborted: false });
      }
      return String(disposition);
    } catch (err) {
      // 进程崩溃类错误：一次重启重试（同一会话文件已失效，按新会话继续）
      if (this.restarts < 1) {
        this.restarts += 1;
        await this.stopClient();
        const c2 = await this.ensureClient();
        await this.ensureSession(c2, sessionId, undefined);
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
    this.currentSessionId = sessionId;
    const client = await this.ensureClient();
    const disp = await client.steer(message);
    return disp === "handled" ? "handled" : "queued";
  }

  async abort(sessionId: string): Promise<void> {
    this.currentSessionId = sessionId;
    await this.client?.abort();
  }

  onEvent(cb: (e: ChatStreamEvent) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.listeners.clear();
    await this.stopClient();
  }
}

function sameMcp(a: PiMcpConfig | undefined, b: PiMcpConfig | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.serverScript === b.serverScript &&
    a.indexDb === b.indexDb &&
    a.workspaceRoot === b.workspaceRoot
  );
}
