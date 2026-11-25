/**
 * ContextBuilder —— 把提问作用域变成 LLM 上下文（设计文档 5.6，核心模块）。
 *
 * M4 起改为「编排器 + 可插拔 ContextProvider」：
 * 内置 provider 见 context/providers.ts；本模块只负责调度、排序与预算裁剪。
 * 裁剪策略：超预算时从低优先级截断，且显式标注省略，不允许无声丢弃。
 */
import type { AskScope, ContextProviderInfo, SymbolNode } from "@guanzhao/protocol";
import { estimateTokens } from "@guanzhao/shared";
import { TreeSitterService } from "@guanzhao/treesitter";
import type { IndexService } from "@guanzhao/indexer";
import {
  createBuiltinProviders,
  type ContextBuildContext,
  type ContextProvider,
  type ContextSection,
} from "./context/providers";
import type { NotesStore } from "./notes-store";
import type { PreferencesStore } from "./preferences";
import type { WorkspaceService } from "./workspace";

/** 回答空间预留后，上下文总预算（按模型窗口动态化的简化版） */
const CONTEXT_BUDGET = 24_000;

export interface BuiltContext {
  /** 完整 prompt（系统提示由 pi 提示模板承载，此处为用户消息体） */
  message: string;
  tokenEstimate: number;
  /** 实际注入的段落 id（调试/测试用） */
  sections: string[];
}

export class ContextBuilder {
  private index: IndexService | null = null;
  private readonly providers: ContextProvider[] = createBuiltinProviders();
  private readonly disabled: Set<string>;

  constructor(
    private workspace: WorkspaceService,
    private notes: NotesStore,
    private preferences: PreferencesStore,
  ) {
    this.disabled = new Set(preferences.disabledContextProviders);
  }

  /** 索引就绪后注入（可为 null：降级为纯 tree-sitter 路径） */
  attachIndex(index: IndexService | null): void {
    this.index = index;
  }

  listProviders(): ContextProviderInfo[] {
    return this.providers.map((p) => ({
      id: p.id,
      displayName: p.displayName,
      description: p.description,
      enabled: !this.disabled.has(p.id),
    }));
  }

  setProviderEnabled(id: string, enabled: boolean): ContextProviderInfo[] {
    if (!this.providers.some((p) => p.id === id)) throw new Error(`未知 ContextProvider: ${id}`);
    if (enabled) this.disabled.delete(id);
    else this.disabled.add(id);
    this.preferences.setProviderEnabled(id, enabled);
    return this.listProviders();
  }

  async build(scope: AskScope, question: string): Promise<BuiltContext> {
    const ctx = this.createBuildContext(scope, question);
    const sections: ContextSection[] = [];
    for (const provider of this.providers) {
      if (this.disabled.has(provider.id) || !provider.supports(scope)) continue;
      try {
        sections.push(...(await provider.provide(ctx)));
      } catch {
        /* 单个 provider 失败不影响其他上下文来源 */
      }
    }
    sections.sort((a, b) => b.priority - a.priority);
    const parts = this.budgetSections(sections);
    parts.push(`## 用户问题\n\n${question}`);
    const body = parts.join("\n\n");
    return {
      message: body,
      tokenEstimate: estimateTokens(body),
      sections: sections.map((s) => s.id),
    };
  }

  private createBuildContext(scope: AskScope, question: string): ContextBuildContext {
    const docCache = new Map<string, Promise<{ doc: Awaited<ReturnType<WorkspaceService["readFile"]>>; version: number }>>();
    const symbolCache = new Map<string, Promise<SymbolNode[]>>();
    const readDoc = (relPath: string) => {
      let p = docCache.get(relPath);
      if (!p) {
        p = (async () => {
          const doc = await this.workspace.readFile(relPath);
          const version = await this.workspace.fileVersion(relPath);
          return { doc, version };
        })();
        docCache.set(relPath, p);
      }
      return p;
    };
    const symbolsOf = (relPath: string) => {
      let p = symbolCache.get(relPath);
      if (!p) {
        p = (async () => {
          const { doc, version } = await readDoc(relPath);
          return TreeSitterService.getSymbols(relPath, doc.text, version);
        })();
        symbolCache.set(relPath, p);
      }
      return p;
    };
    return {
      scope,
      question,
      workspace: this.workspace,
      index: this.index,
      notes: this.notes,
      readDoc,
      symbolsOf,
    };
  }

  /** 按优先级保留，超预算时截断并显式标注 */
  private budgetSections(sections: ContextSection[]): string[] {
    const kept: string[] = [];
    let used = 0;
    for (let i = 0; i < sections.length; i++) {
      const text = renderSection(sections[i]);
      const cost = estimateTokens(text);
      if (used + cost <= CONTEXT_BUDGET) {
        kept.push(text);
        used += cost;
        continue;
      }
      const remaining = CONTEXT_BUDGET - used;
      if (remaining > 200) {
        const truncated = truncateLines(sections[i].content, remaining - 120);
        kept.push(
          renderSection({
            ...sections[i],
            content: `${truncated}\n\n> …本节超预算，已省略剩余内容…`,
          }),
        );
      }
      const omitted = sections.length - i;
      kept.push(`> …上下文超预算，已省略其余 ${omitted} 个段落…`);
      break;
    }
    return kept;
  }
}

function renderSection(section: ContextSection): string {
  return section.title ? `## ${section.title}\n\n${section.content}` : section.content;
}

function truncateLines(text: string, budget: number): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let used = 0;
  let omitted = 0;
  for (const line of lines) {
    const cost = estimateTokens(line) + 1;
    if (used + cost > budget) {
      omitted += 1;
      continue;
    }
    used += cost;
    out.push(line);
  }
  if (omitted > 0) out.push(`…省略 ${omitted} 行…`);
  return out.join("\n");
}
