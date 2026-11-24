/**
 * 纯 DB 查询（无 tree-sitter 依赖）——IndexService 与 MCP server 共用。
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

export function tokenizeQuery(query: string): string[] {
  return query
    .split(/[^\p{L}\p{N}_]+/u)
    .filter((t) => t.length >= 2)
    .slice(0, 12);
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
    const ftsQuery = tokens.map((t) => `"${t}"`).join(" OR ");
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

  for (const t of tokens.length ? tokens : [query.trim()]) {
    const rows = db
      .prepare(
        `SELECT id, path, name, signature, start_line, end_line, content
         FROM chunk WHERE name LIKE ? LIMIT 10`,
      )
      .all(`%${t}%`) as unknown as ChunkRow[];
    for (const row of rows) {
      const id = Number(row.id);
      const existing = hits.get(id);
      const boost = row.name?.toLowerCase() === t.toLowerCase() ? 1.5 : 0.5;
      if (existing) {
        existing.score += boost;
        existing.source = "symbol";
      } else {
        hits.set(id, toHit(row, tokens, boost, "symbol"));
      }
    }
  }

  return [...hits.values()].sort((a, b) => b.score - a.score).slice(0, k);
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

export function allTopSymbols(db: Db): Array<{
  id: string;
  path: string;
  kind: string;
  name: string;
  signature: string;
  startLine: number;
  endLine: number;
}> {
  return db
    .prepare(
      "SELECT id, path, kind, name, signature, start_line AS startLine, end_line AS endLine FROM symbol WHERE parent_id IS NULL",
    )
    .all() as ReturnType<typeof allTopSymbols>;
}
