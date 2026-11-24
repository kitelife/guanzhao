/**
 * 通用工具函数（前后端共用）。
 */
import { createHash } from "node:crypto";

/** 粗略 token 估算：CJK 字符按 1 token、其余按 4 字符 1 token（设计文档 5.6 预算裁剪用） */
export function estimateTokens(text: string): number {
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    if (/[　-鿿豈-﫿]/.test(ch)) cjk++;
    else other++;
  }
  return cjk + Math.ceil(other / 4);
}

/** id 生成：path + 范围哈希 */
export function symbolId(path: string, fullStart: number, fullEnd: number): string {
  return createHash("sha1").update(`${path}:${fullStart}-${fullEnd}`).digest("hex").slice(0, 16);
}

/** 按 token 预算截断文本，显式标注省略（不允许无声丢弃） */
export function truncateToBudget(text: string, budget: number): { text: string; omittedLines: number } {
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
  if (omitted > 0) out.push(`// …省略 ${omitted} 行…`);
  return { text: out.join("\n"), omittedLines: omitted };
}

export function debounce<T extends (...args: never[]) => void>(fn: T, ms: number): T {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return ((...args: never[]) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  }) as T;
}
