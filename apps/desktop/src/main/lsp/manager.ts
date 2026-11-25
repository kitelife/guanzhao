/**
 * LspManager —— language server 生命周期与请求路由（设计文档 5.3）。
 * 任何失败都降级为 null/[]（tree-sitter 路径保底），绝不阻塞主流程。
 */
import { languageByPath, type LanguageEntry } from "@guanzhao/lang-registry";
import type { DiagnosticInfo, HoverInfo, LocationRef, Position, SymbolNode } from "@guanzhao/protocol";
import { LspSession } from "./client";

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
  starting?: Promise<LspSession | null>;
}

export class LspManager {
  private slots = new Map<string, SessionSlot>();
  private disposed = false;
  private diagnostics = new Map<string, DiagnosticInfo[]>();
  private diagListeners = new Set<(relPath: string) => void>();

  constructor(private opts: LspManagerOptions) {}

  /** 诊断到达时通知（转发 IPC 用） */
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

  /** 切换项目根（重新打开工作区时调用）：销毁既有会话 */
  async attachRoot(rootPath: string): Promise<void> {
    if (rootPath === this.opts.rootPath) return;
    await this.dispose();
    this.disposed = false;
    this.opts = { ...this.opts, rootPath };
  }

  /** 惰性启动；不可用返回 null（调用方降级） */
  async ensureServer(relPath: string): Promise<LspSession | null> {
    if (this.disposed) return null;
    const entry = languageByPath(relPath);
    if (!entry?.lsp) return null;

    const existing = this.slots.get(entry.id);
    if (existing) {
      if (!existing.session.dead) {
        existing.lastUsed = Date.now();
        return existing.session;
      }
      this.slots.delete(entry.id);
    }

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

    const slot: SessionSlot = { session, entry, lastUsed: Date.now() };
    const starting = session
      .start()
      .then(() => {
        slot.starting = undefined;
        return session;
      })
      .catch(() => {
        // 启动失败：记录不可用，本次会话不再对该语言重试（M3 设置页可手动重试）
        this.slots.delete(entry.id);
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
    await Promise.all([...this.slots.values()].map((s) => s.session.dispose()));
    this.slots.clear();
    this.diagnostics.clear();
    this.diagListeners.clear();
  }
}
