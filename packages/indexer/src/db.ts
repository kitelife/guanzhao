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

export interface OpenDbOptions {
  /**
   * 只读连接（MCP server 用）：不建表、不迁移、不写 PRAGMA，
   * 避免与主进程写入争抢写锁，也避免把只读工具变成潜在写入口。
   */
  readOnly?: boolean;
}

export function openDb(dbPath: string, opts: OpenDbOptions = {}): Db {
  if (opts.readOnly) {
    return new DatabaseSync(dbPath, { readOnly: true }) as Db;
  }
  const db = new DatabaseSync(dbPath) as Db;
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

/** FTS 内容格式版本：变更分词/写入格式时递增，触发一次性重建 */
const FTS_VERSION = "2";

/** 向后兼容迁移：老库的 chunk 表没有向量列（M4 新增）；FTS 格式变更触发重建 */
function migrate(db: Db): void {
  const cols = new Set(
    (db.prepare("PRAGMA table_info(chunk)").all() as Array<{ name: string }>).map((c) => c.name),
  );
  if (!cols.has("embedding")) db.exec("ALTER TABLE chunk ADD COLUMN embedding BLOB");
  if (!cols.has("embedding_model")) db.exec("ALTER TABLE chunk ADD COLUMN embedding_model TEXT");

  const row = db.prepare("SELECT value FROM meta WHERE key = 'fts_version'").get() as
    | { value?: string }
    | undefined;
  if (row?.value !== FTS_VERSION) {
    // 旧内容未做 CJK 二元组展开，无法与新的查询方式对齐：清空后由下次 build 重建
    db.exec("DELETE FROM chunk_fts; DELETE FROM chunk; DELETE FROM symbol; DELETE FROM file;");
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('fts_version', ?)").run(FTS_VERSION);
  }
}
