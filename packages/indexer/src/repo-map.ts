/**
 * RepoMap —— 项目结构摘要（设计文档 5.5，借鉴 Aider 的 repo map 思想）。
 *
 * 排序 = 符号名被引用的 chunk 数（由 FTS 索引统计，避免全表 LIKE 扫描）
 *      + 查询相关性加权 + 类型权重。
 *
 * 该函数处于提问关键路径上（主进程同步执行），因此：
 * - 只对候选符号做有上限的 FTS 计数；
 * - 结果按 (索引 revision, 预算, 文件数, 聚焦词) 缓存，避免每次提问重复计算。
 */
import { estimateTokens } from "@guanzhao/shared";
import type { IndexService } from "./index-service";

export interface RepoMapOptions {
  /** token 预算 */
  budget: number;
  /** 聚焦查询（用户问题）：命中符号提权 */
  focusQuery?: string;
  /** 最多列出的文件数 */
  maxFiles?: number;
}

interface RankedSymbol {
  id: string;
  path: string;
  kind: string;
  name: string;
  signature: string;
  startLine: number;
  score: number;
}

/** 单次计算最多统计多少个不同符号名的引用度（FTS 计数是索引查询，但仍不宜无上限） */
const MAX_MENTION_LOOKUPS = 240;
const CLASS_LIKE = new Set(["class", "interface", "struct", "enum"]);

/** 按 IndexService 实例隔离缓存；revision 变化即失效 */
const mapCache = new WeakMap<IndexService, Map<string, { revision: number; value: string }>>();

export function buildRepoMap(index: IndexService, opts: RepoMapOptions): string {
  const focusTokens = (opts.focusQuery ?? "")
    .split(/[^\p{L}\p{N}_]+/u)
    .filter((t) => t.length >= 2)
    .map((t) => t.toLowerCase());
  const maxFiles = opts.maxFiles ?? 60;
  const cacheKey = `${opts.budget}|${maxFiles}|${focusTokens.join(",")}`;

  const perIndex = mapCache.get(index) ?? new Map();
  mapCache.set(index, perIndex);
  const cached = perIndex.get(cacheKey);
  if (cached && cached.revision === index.revision) return cached.value;

  const value = computeRepoMap(index, { budget: opts.budget, maxFiles }, focusTokens);
  perIndex.set(cacheKey, { revision: index.revision, value });
  return value;
}

function computeRepoMap(
  index: IndexService,
  opts: { budget: number; maxFiles: number },
  focusTokens: string[],
): string {
  const symbols = index.allSymbolsFlat();
  if (symbols.length === 0) {
    return "（项目尚无符号索引）";
  }

  // 候选优先级：聚焦命中 > 类/接口/结构 > 其它；引用度只对有上限的候选计算
  const candidates = symbols
    .map((s) => ({
      symbol: s,
      hay: `${s.name} ${s.signature}`.toLowerCase(),
      focusHit: focusTokens.some((t) => `${s.name} ${s.signature}`.toLowerCase().includes(t)),
    }))
    .sort((a, b) => {
      if (a.focusHit !== b.focusHit) return a.focusHit ? -1 : 1;
      const ak = CLASS_LIKE.has(a.symbol.kind) ? 1 : 0;
      const bk = CLASS_LIKE.has(b.symbol.kind) ? 1 : 0;
      return bk - ak;
    });

  const mentionCache = new Map<string, number>();
  let lookups = 0;
  const mentionOf = (name: string): number => {
    if (name.length < 3) return 0;
    const hit = mentionCache.get(name);
    if (hit !== undefined) return hit;
    if (lookups >= MAX_MENTION_LOOKUPS) return 0;
    lookups += 1;
    const count = index.countMentions(name);
    mentionCache.set(name, count);
    return count;
  };

  const ranked: RankedSymbol[] = candidates.map(({ symbol: s, focusHit }) => {
    let score = Math.min(mentionOf(s.name), 20);
    if (focusHit) score += 8;
    if (CLASS_LIKE.has(s.kind)) score += 2;
    return { ...s, score };
  });

  ranked.sort((a, b) => b.score - a.score);

  // 按文件分组输出签名（每文件最多 12 条，避免单文件挤占预算）
  const byFile = new Map<string, RankedSymbol[]>();
  for (const s of ranked) {
    if (byFile.size >= opts.maxFiles && !byFile.has(s.path)) continue;
    const list = byFile.get(s.path) ?? [];
    if (list.length >= 12) continue;
    list.push(s);
    byFile.set(s.path, list);
  }

  const out: string[] = ["## 项目结构摘要（Repo Map，仅签名）"];
  let used = estimateTokens(out[0]);
  for (const [file, syms] of byFile) {
    const lines = [`${file}:`];
    for (const s of syms) {
      lines.push(`  - [${s.kind}] ${s.signature} (L${s.startLine + 1})`);
    }
    const block = lines.join("\n");
    const cost = estimateTokens(block);
    if (used + cost > opts.budget) {
      out.push("…（Repo Map 已达预算，其余文件省略）");
      break;
    }
    used += cost;
    out.push(block);
  }
  return out.join("\n");
}
