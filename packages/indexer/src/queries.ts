/**
 * 纯 DB 查询（无 tree-sitter 依赖）——IndexService 与 MCP server 共用。
 *
 * 中文检索：FTS5 的 unicode61 会把整段中文当成一个 token，无法用中文提问命中
 * 中文注释。因此写入 FTS 时追加 CJK 二元组（bigram）串，查询时同样展开二元组，
 * 两侧一致即可获得可用的中文召回（无需引入分词依赖）。
 */
import type { Db } from "./db";
import type { SearchHit } from "./index-service";

interface ChunkRow {
  id: number;
  path: string;
  name: string | null;
  signature: string | null;
  start_line: number;
  end_line: number;
  content: string;
}

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/;

/** 提取文本中的 CJK 二元组（非 CJK 片段只作分隔） */
export function cjkBigrams(text: string): string[] {
  const out: string[] = [];
  let run = "";
  const flush = () => {
    if (!run) return;
    const chars = [...run];
    if (chars.length === 1) out.push(chars[0]);
    for (let i = 0; i + 1 < chars.length; i++) out.push(chars[i] + chars[i + 1]);
    run = "";
  };
  for (const ch of text) {
    if (CJK.test(ch)) run += ch;
    else flush();
  }
  flush();
  return out;
}

/** 写入 FTS 的内容：原文 + CJK 二元组（原文保留，保证英文检索与高亮不变） */
export function segmentForFts(text: string): string {
  const grams = cjkBigrams(text);
  return grams.length > 0 ? `${text}\n${grams.join(" ")}` : text;
}

/** 查询词展开：英文按单词（≥2 字符），CJK 按二元组 */
export function tokenizeQuery(query: string): string[] {
  const terms = new Set<string>();
  for (const raw of query.split(/[^\p{L}\p{N}_]+/u)) {
    if (!raw) continue;
    if ([...raw].some((ch) => CJK.test(ch))) {
      for (const gram of cjkBigrams(raw)) terms.add(gram);
    } else if (raw.length >= 2) {
      terms.add(raw);
    }
  }
  return [...terms].slice(0, 32);
}

/** LIKE 通配符转义（`_` 是 LIKE 的任意单字符，不转义会导致 `foo_bar` 误命中） */
function escapeLike(token: string): string {
  return token.replace(/[\\%_]/g, (m) => `\\${m}`);
}

export function snippetOf(content: string, tokens: string[], maxLines = 6): string {
  const lines = content.split("\n");
  if (tokens.length === 0) return lines.slice(0, maxLines).join("\n");
  const lower = tokens.map((t) => t.toLowerCase());
  let start = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].toLowerCase();
    if (lower.some((t) => l.includes(t))) {
      start = Math.max(0, i - 1);
      break;
    }
  }
  return lines.slice(start, start + maxLines).join("\n");
}

function toHit(row: ChunkRow, tokens: string[], score: number, source: "fts" | "symbol"): SearchHit {
  return {
    chunkId: Number(row.id),
    path: row.path,
    name: row.name,
    signature: row.signature,
    startLine: row.start_line,
    endLine: row.end_line,
    snippet: snippetOf(row.content, tokens),
    score,
    source,
  };
}

/** 混合检索：FTS5 BM25 + 符号名命中融合 */
export function searchHybrid(db: Db, query: string, k = 8): SearchHit[] {
  const hits = new Map<number, SearchHit>();
  const tokens = tokenizeQuery(query);
  if (tokens.length === 0 && !query.trim()) return [];

  if (tokens.length > 0) {
    const ftsQuery = tokens.map((t) => `"${t.replace(/"/g, '""')}"`).join(" OR ");
    try {
      const rows = db
        .prepare(
          `SELECT rowid AS id, bm25(chunk_fts, 4.0, 2.0, 1.0) AS rank
           FROM chunk_fts WHERE chunk_fts MATCH ? ORDER BY rank LIMIT 30`,
        )
        .all(ftsQuery) as Array<{ id: number; rank: number }>;
      for (const row of rows) {
        const chunk = chunkById(db, Number(row.id));
        if (chunk) hits.set(chunk.chunkId, { ...chunk, score: -row.rank, source: "fts" });
      }
    } catch {
      /* FTS 查询语法问题时忽略该路召回 */
    }
  }

  // 符号名模糊召回：FTS 已召回足够多结果时跳过（chunk.name LIKE 是全表扫描）
  const needSymbolRecall = hits.size < k * 2;
  for (const t of needSymbolRecall ? (tokens.length ? tokens : [query.trim()]) : []) {
    const rows = db
      .prepare(
        `SELECT id, path, name, signature, start_line, end_line, content
         FROM chunk WHERE name LIKE ? ESCAPE '\\' LIMIT 10`,
      )
      .all(`%${escapeLike(t)}%`) as unknown as ChunkRow[];
    for (const row of rows) {
      const id = Number(row.id);
      const existing = hits.get(id);
      const boost = row.name?.toLowerCase() === t.toLowerCase() ? 1.5 : 0.5;
      if (existing) {
        existing.score += boost;
      } else {
        hits.set(id, toHit(row, tokens, boost, "symbol"));
      }
    }
  }

  return [...hits.values()].sort((a, b) => b.score - a.score).slice(0, k);
}

/**
 * 统计包含某符号名的 chunk 数（FTS 索引驱动，避免全表 LIKE 扫描）。
 * 用于 Repo Map 的“被引用度”排序；FTS 语法异常时返回 0。
 */
export function countChunksMatching(db: Db, name: string): number {
  const term = name.replace(/"/g, '""');
  try {
    const row = db
      .prepare("SELECT COUNT(*) AS c FROM chunk_fts WHERE chunk_fts MATCH ?")
      .get(`"${term}"`) as { c: number } | undefined;
    return Number(row?.c ?? 0);
  } catch {
    return 0;
  }
}

export function chunkById(db: Db, id: number): SearchHit | null {
  const row = db
    .prepare("SELECT id, path, name, signature, start_line, end_line, content FROM chunk WHERE id = ?")
    .get(id) as ChunkRow | undefined;
  return row ? toHit(row, [], 0, "fts") : null;
}

export function symbolsInFile(
  db: Db,
  relPath: string,
): Array<{ id: string; name: string; kind: string; signature: string; startLine: number; endLine: number }> {
  return db
    .prepare(
      "SELECT id, name, kind, signature, start_line AS startLine, end_line AS endLine FROM symbol WHERE path = ? ORDER BY start_line",
    )
    .all(relPath) as ReturnType<typeof symbolsInFile>;
}

export function allTopSymbols(
  db: Db,
  includeNested = false,
): Array<{
  id: string;
  path: string;
  kind: string;
  name: string;
  signature: string;
  startLine: number;
  endLine: number;
}> {
  const where = includeNested ? "" : "WHERE parent_id IS NULL";
  return db
    .prepare(
      `SELECT id, path, kind, name, signature, start_line AS startLine, end_line AS endLine FROM symbol ${where}`,
    )
    .all() as ReturnType<typeof allTopSymbols>;
}
