/**
 * RepoMap —— 项目结构摘要（设计文档 5.5，借鉴 Aider 的 repo map 思想）。
 * 简化版 PageRank：符号引用度（名字被其他块提及的次数）+ 查询相关性加权。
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

export function buildRepoMap(index: IndexService, opts: RepoMapOptions): string {
  const symbols = index.allSymbols();
  if (symbols.length === 0) {
    return "（项目尚无符号索引）";
  }

  // 引用度：符号名（≥3 字符）在其他块的内容中出现次数
  const nameCount = new Map<string, number>();
  for (const s of symbols) {
    if (s.name.length >= 3) {
      const hits = index.search(s.name, 6);
      nameCount.set(s.name, hits.filter((h) => h.name !== s.name).length);
    }
    if (nameCount.size > 400) break; // 大项目限流
  }

  const focusTokens = (opts.focusQuery ?? "")
    .split(/[^\p{L}\p{N}_]+/u)
    .filter((t) => t.length >= 2)
    .map((t) => t.toLowerCase());

  const ranked: RankedSymbol[] = symbols.map((s) => {
    let score = Math.min(nameCount.get(s.name) ?? 0, 20);
    const hay = `${s.name} ${s.signature}`.toLowerCase();
    for (const t of focusTokens) {
      if (hay.includes(t)) score += 8;
    }
    if (s.kind === "class" || s.kind === "interface" || s.kind === "struct") score += 2;
    return { ...s, score };
  });

  ranked.sort((a, b) => b.score - a.score);

  // 按文件分组输出签名
  const byFile = new Map<string, RankedSymbol[]>();
  for (const s of ranked) {
    const list = byFile.get(s.path) ?? [];
    if (list.length < 12) list.push(s);
    byFile.set(s.path, list);
    if (byFile.size >= (opts.maxFiles ?? 60)) break;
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
