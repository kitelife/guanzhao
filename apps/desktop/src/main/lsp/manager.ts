/**
 * LspManager —— language server 生命周期与请求路由（设计文档 5.3）。
 * 任何失败都降级为 null/[]（tree-sitter 路径保底），绝不阻塞主流程。
 *
 * 生命周期：
 * - 惰性启动（首次请求该语言）；
 * - 空闲回收（默认 10 分钟无请求优雅关闭，`idleTimeoutMs=0` 关闭该行为）；
 * - 崩溃/退出后按指数退避重建（最多连续 3 次，之后冷却 5 分钟再试）；
 * - 切换项目时销毁会话，但**保留诊断订阅者**（IPC 只注册一次）。
 */
import { languageByPath, type LanguageEntry } from "@guanzhao/lang-registry";
import type { DiagnosticInfo, HoverInfo, LocationRef, Position, SymbolNode } from "@guanzhao/protocol";
import { LspSession } from "./client";

const DEFAULT_IDLE_TIMEOUT = 10 * 60 * 1000;
const MAX_CONSECUTIVE_FAILURES = 3;
const FAILURE_COOLDOWN = 5 * 60 * 1000;

export interface LspManagerOptions {
  /** 项目根（绝对路径） */
  rootPath: string;
  /** 命令覆盖：languageId -> {command, args}（测试/设置页用） */
  commandOverrides?: Record<string, { command: string; args: string[] }>;
  /** 空闲自动关闭（ms），0 表示不关 */
  idleTimeoutMs?: number;
}

interface SessionSlot {
  session: LspSession;
  entry: LanguageEntry;
  lastUsed: number;
  idleTimer: ReturnType<typeof setTimeout> | null;
  starting?: Promise<LspSession | null>;
}

interface FailureState {
  count: number;
  nextAttemptAt: number;
}

export class LspManager {
  private slots = new Map<string, SessionSlot>();
  private failures = new Map<string, FailureState>();
  private disposed = false;
  private diagnostics = new Map<string, DiagnosticInfo[]>();
  private diagListeners = new Set<(relPath: string) => void>();

  constructor(private opts: LspManagerOptions) {}

  /** 诊断到达时通知（转发 IPC 用）。订阅在 attachRoot 后仍然有效。 */
  onDiagnostics(cb: (relPath: string) => void): () => void {
    this.diagListeners.add(cb);
    return () => this.diagListeners.delete(cb);
  }

  getDiagnostics(relPath: string): DiagnosticInfo[] {
    return this.diagnostics.get(relPath) ?? [];
  }

  allDiagnostics(): DiagnosticInfo[] {
    return [...this.diagnostics.values()].flat();
  }

  /** 切换项目根（重新打开工作区时调用）：销毁既有会话，保留订阅者 */
  async attachRoot(rootPath: string): Promise<void> {
    if (rootPath === this.opts.rootPath) return;
    await this.disposeSessions();
    this.disposed = false;
    this.opts = { ...this.opts, rootPath };
    this.failures.clear();
  }

  /** 惰性启动；不可用返回 null（调用方降级） */
  async ensureServer(relPath: string): Promise<LspSession | null> {
    if (this.disposed) return null;
    const entry = languageByPath(relPath);
    if (!entry?.lsp) return null;

    const existing = this.slots.get(entry.id);
    if (existing) {
      if (!existing.session.dead) {
        this.touch(existing);
        return existing.session;
      }
      // 进程死亡：记录失败并清理槽位，交由退避策略决定是否重建
      this.noteFailure(entry.id);
      this.dropSlot(entry.id);
    }

    // 退避窗口内不重试（连续失败达到上限后进入冷却）
    const failure = this.failures.get(entry.id);
    if (failure && Date.now() < failure.nextAttemptAt) return null;

    // 并发启动去重
    const inflight = this.slots.get(entry.id)?.starting;
    if (inflight) return inflight;

    const override = this.opts.commandOverrides?.[entry.id];
    const session = new LspSession({
      languageId: entry.id,
      command: override?.command ?? entry.lsp.command,
      args: override?.args ?? entry.lsp.args,
      rootPath: this.opts.rootPath,
      onDiagnostics: (relPath, diags) => {
        this.diagnostics.set(relPath, diags);
        for (const cb of this.diagListeners) cb(relPath);
      },
    });

    const slot: SessionSlot = {
      session,
      entry,
      lastUsed: Date.now(),
      idleTimer: null,
    };
    const starting = session
      .start()
      .then(() => {
        slot.starting = undefined;
        this.failures.delete(entry.id);
        this.touch(slot);
        return session;
      })
      .catch(() => {
        slot.starting = undefined;
        this.noteFailure(entry.id);
        this.dropSlot(entry.id);
        // 释放可能已部分启动的进程，避免僵尸 server
        void session.dispose();
        return null;
      });
    slot.starting = starting;
    this.slots.set(entry.id, slot);
    return starting;
  }

  async hover(relPath: string, text: string, pos: Position): Promise<HoverInfo | null> {
    const s = await this.ensureServer(relPath);
    return s ? s.hover(relPath, text, pos).catch(() => null) : null;
  }

  async definition(relPath: string, text: string, pos: Position): Promise<LocationRef[]> {
    const s = await this.ensureServer(relPath);
    return s ? s.definition(relPath, text, pos).catch(() => []) : [];
  }

  async references(relPath: string, text: string, pos: Position): Promise<LocationRef[]> {
    const s = await this.ensureServer(relPath);
    return s ? s.references(relPath, text, pos).catch(() => []) : [];
  }

  async documentSymbols(relPath: string, text: string): Promise<SymbolNode[]> {
    const s = await this.ensureServer(relPath);
    return s ? s.documentSymbols(relPath, text).catch(() => []) : [];
  }

  /** 当前活跃 server 状态（设置页/状态栏用） */
  status(): Array<{ languageId: string; alive: boolean; command: string }> {
    return [...this.slots.values()].map((s) => ({
      languageId: s.entry.id,
      alive: !s.session.dead,
      command: s.entry.lsp?.command ?? "",
    }));
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await this.disposeSessions();
    this.diagListeners.clear();
  }

  private async disposeSessions(): Promise<void> {
    const slots = [...this.slots.values()];
    this.slots.clear();
    this.diagnostics.clear();
    await Promise.all(
      slots.map((s) => {
        if (s.idleTimer) clearTimeout(s.idleTimer);
        return s.session.dispose();
      }),
    );
  }

  private touch(slot: SessionSlot): void {
    slot.lastUsed = Date.now();
    const idle = this.opts.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT;
    if (slot.idleTimer) clearTimeout(slot.idleTimer);
    if (idle <= 0) {
      slot.idleTimer = null;
      return;
    }
    slot.idleTimer = setTimeout(() => {
      // 空闲回收：仅当没有并发启动在进行时
      if (slot.starting || Date.now() - slot.lastUsed < idle) return;
      this.dropSlot(slot.entry.id);
      void slot.session.dispose();
    }, idle);
    slot.idleTimer.unref?.();
  }

  private dropSlot(languageId: string): void {
    const slot = this.slots.get(languageId);
    if (!slot) return;
    if (slot.idleTimer) clearTimeout(slot.idleTimer);
    this.slots.delete(languageId);
  }

  private noteFailure(languageId: string): void {
    const prev = this.failures.get(languageId);
    const count = (prev?.count ?? 0) + 1;
    // 前几次短退避（1s/2s/4s），连续失败达到上限后进入 5 分钟冷却
    const backoff =
      count >= MAX_CONSECUTIVE_FAILURES ? FAILURE_COOLDOWN : 1_000 * 2 ** (count - 1);
    this.failures.set(languageId, { count, nextAttemptAt: Date.now() + backoff });
  }
}
