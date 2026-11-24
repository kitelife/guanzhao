/**
 * IndexService —— 符号表 + 语义块 + FTS5 混合检索（设计文档 5.5）。
 * 向量检索留待后续（接口上 semanticSearch 即混合检索，见 README 版本约束）。
 */
import { languageByPath } from "@guanzhao/lang-registry";
import type { SymbolNode } from "@guanzhao/protocol";
import { estimateTokens } from "@guanzhao/shared";
import { TreeSitterService } from "@guanzhao/treesitter";
import type { Db } from "./db";
import { allTopSymbols, searchHybrid, symbolsInFile } from "./queries";

export interface IndexFileMeta {
  path: string;
  mtime: number;
  size: number;
}

export interface IndexFileSource {
  listFiles(): Promise<IndexFileMeta[]>;
  readFile(relPath: string): Promise<string>;
}

export interface IndexProgress {
  done: number;
  total: number;
  current: string;
  skipped: number;
}

export interface SearchHit {
  chunkId: number;
  path: string;
  name: string | null;
  signature: string | null;
  startLine: number;
  endLine: number;
  snippet: string;
  score: number;
  source: "fts" | "symbol";
}

const MAX_CHUNK_LINES = 800;
const BATCH_YIELD_EVERY = 20;

export class IndexService {
  constructor(
    private db: Db,
    private source: IndexFileSource,
  ) {}

  /** 全量构建（mtime/size 未变的文件跳过；可续传） */
  async build(onProgress?: (p: IndexProgress) => void): Promise<void> {
    const files = await this.source.listFiles();
    const indexed = this.db.prepare("SELECT path, mtime, size FROM file");
    const known = new Map<string, { mtime: number; size: number }>();
    for (const row of indexed.all() as Array<{ path: string; mtime: number; size: number }>) {
      known.set(row.path, row);
    }

    let done = 0;
    let skipped = 0;
    for (const f of files) {
      const prev = known.get(f.path);
      if (prev && prev.mtime === f.mtime && prev.size === f.size) {
        skipped += 1;
      } else {
        await this.rebuildFile(f.path, f.mtime, f.size);
      }
      done += 1;
      if (done % BATCH_YIELD_EVERY === 0) {
        onProgress?.({ done, total: files.length, current: f.path, skipped });
        await new Promise((r) => setImmediate(r));
      }
    }
    onProgress?.({ done, total: files.length, current: "", skipped });
  }

  async rebuildFile(relPath: string, mtime?: number, size?: number): Promise<void> {
    const entry = languageByPath(relPath);
    if (!entry) return; // 未注册语言不进索引

    let text: string;
    try {
      text = await this.source.readFile(relPath);
    } catch {
      return;
    }
    const stat = { mtime: mtime ?? 0, size: size ?? text.length };

    // 清旧数据（先 FTS 后 chunk，rowid 对齐）
    this.db
      .prepare("DELETE FROM chunk_fts WHERE rowid IN (SELECT id FROM chunk WHERE path = ?)")
      .run(relPath);
    this.db.prepare("DELETE FROM chunk WHERE path = ?").run(relPath);
    this.db.prepare("DELETE FROM symbol WHERE path = ?").run(relPath);

    const parsed = await TreeSitterService.parse(relPath, text, stat.mtime + text.length);
    const symbols = parsed?.symbols ?? [];
    const flat: SymbolNode[] = [];
    const flatten = (nodes: SymbolNode[]) => {
      for (const n of nodes) {
        flat.push(n);
        flatten(n.children);
      }
    };
    flatten(symbols);

    const insertSym = this.db.prepare(
      "INSERT OR REPLACE INTO symbol (id, path, kind, name, signature, start_line, end_line, parent_id) VALUES (?,?,?,?,?,?,?,?)",
    );
    const insertChunk = this.db.prepare(
      "INSERT INTO chunk (path, symbol_id, name, signature, start_line, end_line, content, token_est) VALUES (?,?,?,?,?,?,?,?)",
    );
    const insertFts = this.db.prepare(
      "INSERT INTO chunk_fts (rowid, name, signature, content) VALUES (?,?,?,?)",
    );

    const insertChunkFor = (name: string, signature: string, s: SymbolNode, content: string) => {
      const r = insertChunk.run(
        relPath,
        s.id,
        name,
        signature,
        s.fullRange.start.line,
        s.fullRange.end.line,
        content,
        estimateTokens(content),
      );
      const rowid = Number(r.lastInsertRowid);
      insertFts.run(rowid, name, signature, content);
    };

    const lines = text.split("\n");
    for (const s of flat) {
      insertSym.run(s.id, relPath, s.kind, s.name, s.signature, s.fullRange.start.line, s.fullRange.end.line, null);
      const content = lines.slice(s.fullRange.start.line, s.fullRange.end.line + 1).join("\n");
      insertChunkFor(s.name, s.signature, s, content);
    }
    // 父子关系补一层 parent_id（扁平树）
    const setParent = this.db.prepare("UPDATE symbol SET parent_id = ? WHERE id = ?");
    const wire = (nodes: SymbolNode[], parentId: string | null) => {
      for (const n of nodes) {
        if (parentId) setParent.run(parentId, n.id);
        wire(n.children, n.id);
      }
    };
    wire(symbols, null);

    if (flat.length === 0 && lines.length <= MAX_CHUNK_LINES) {
      // 无符号文件整体作为一个块
      const pseudo: SymbolNode = {
        id: `${relPath}#file`,
        kind: "block",
        name: relPath,
        signature: relPath,
        range: { start: { line: 0, column: 0 }, end: { line: 0, column: 0 } },
        fullRange: { start: { line: 0, column: 0 }, end: { line: lines.length - 1, column: 0 } },
        children: [],
        language: entry.id,
      };
      insertChunkFor(relPath, relPath, pseudo, text);
    }

    this.db
      .prepare("INSERT OR REPLACE INTO file (path, language, mtime, size, indexed_at) VALUES (?,?,?,?,?)")
      .run(relPath, entry.id, stat.mtime, stat.size, Date.now());
  }

  /** 混合检索：FTS5 BM25 + 符号名命中融合（向量检索后续增强） */
  search(query: string, k = 8): SearchHit[] {
    return searchHybrid(this.db, query, k);
  }

  /** 全部符号（RepoMap 用） */
  allSymbols(): ReturnType<typeof allTopSymbols> {
    return allTopSymbols(this.db);
  }

  /** 文件内全部符号 */
  symbolsInFile(relPath: string): ReturnType<typeof symbolsInFile> {
    return symbolsInFile(this.db, relPath);
  }

  stats(): { files: number; symbols: number; chunks: number } {
    const f = this.db.prepare("SELECT COUNT(*) AS c FROM file").get() as { c: number };
    const s = this.db.prepare("SELECT COUNT(*) AS c FROM symbol").get() as { c: number };
    const c = this.db.prepare("SELECT COUNT(*) AS c FROM chunk").get() as { c: number };
    return { files: Number(f.c), symbols: Number(s.c), chunks: Number(c.c) };
  }
}
