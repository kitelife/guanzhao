/**
 * Common utility functions (usable in the renderer: no Node built-in modules).
 */

/**
 * Rough token estimate: CJK chars count as 1 token, others as 1 token per 4 chars
 * (for budget trimming).
 */
export function estimateTokens(text: string): number {
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    if (/[\u3400-\u9fff\uf900-\ufaff]/.test(ch)) cjk++;
    else other++;
  }
  return cjk + Math.ceil(other / 4);
}

/**
 * id generation: hash of path + range (dual-channel FNV-1a, 16 hex digits).
 * Works in the browser; not cryptographic, only for identifying symbols within the UI.
 */
export function symbolId(path: string, fullStart: number, fullEnd: number): string {
  const text = `${path}:${fullStart}-${fullEnd}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ code, 0x85ebca6b) >>> 0;
  }
  return (h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0")).slice(0, 16);
}

/**
 * Truncate text to a token budget, explicitly marking omissions (no silent dropping).
 */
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
