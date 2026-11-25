/**
 * SQLite（node:sqlite）schema 与连接（设计文档 6.1 的索引部分）。
 * 桌面主进程与 MCP server 共用本文件 —— schema 变更需保持向后兼容。
 */
import { DatabaseSync, type StatementSync } from "node:sqlite";

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY, value TEXT
);
CREATE TABLE IF NOT EXISTS file (
  path TEXT PRIMARY KEY,
  language TEXT,
  mtime INTEGER,
  size INTEGER,
  indexed_at INTEGER
);
CREATE TABLE IF NOT EXISTS symbol (
  id TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  signature TEXT,
  start_line INTEGER NOT NULL,
  end_line INTEGER NOT NULL,
  parent_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_symbol_path ON symbol(path);
CREATE INDEX IF NOT EXISTS idx_symbol_name ON symbol(name);

CREATE TABLE IF NOT EXISTS chunk (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  path TEXT NOT NULL,
  symbol_id TEXT,
  name TEXT,
  signature TEXT,
  start_line INTEGER NOT NULL,
  end_line INTEGER NOT NULL,
  content TEXT NOT NULL,
  token_est INTEGER NOT NULL DEFAULT 0,
  -- 向量检索（M4）：embedding 为 Float32Array 小端字节序；模型名用于增量重建
  embedding BLOB,
  embedding_model TEXT
);
CREATE INDEX IF NOT EXISTS idx_chunk_path ON chunk(path);

-- 独立 FTS5 表（rowid 对齐 chunk.id）
CREATE VIRTUAL TABLE IF NOT EXISTS chunk_fts USING fts5(
  name, signature, content, tokenize='unicode61'
);
`;

export type Db = DatabaseSync & { prepare(sql: string): StatementSync };

export function openDb(dbPath: string): Db {
  const db = new DatabaseSync(dbPath) as Db;
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

/** 向后兼容迁移：老库的 chunk 表没有向量列（M4 新增） */
function migrate(db: Db): void {
  const cols = new Set(
    (db.prepare("PRAGMA table_info(chunk)").all() as Array<{ name: string }>).map((c) => c.name),
  );
  if (!cols.has("embedding")) db.exec("ALTER TABLE chunk ADD COLUMN embedding BLOB");
  if (!cols.has("embedding_model")) db.exec("ALTER TABLE chunk ADD COLUMN embedding_model TEXT");
}
