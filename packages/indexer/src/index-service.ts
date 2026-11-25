/**
 * IndexService —— 符号表 + 语义块 + FTS5 混合检索（设计文档 5.5）。
 * 向量检索留待后续（接口上 semanticSearch 即混合检索，见 README 版本约束）。
 */
import { languageByPath } from "@guanzhao/lang-registry";
import type { SymbolNode } from "@guanzhao/protocol";
import { estimateTokens } from "@guanzhao/shared";
import { TreeSitterService } from "@guanzhao/treesitter";
import type { Db } from "./db";
import { allTopSymbols, chunkById, searchHybrid, symbolsInFile } from "./queries";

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
  /** lexical = tree-sitter/FTS5 建库；vector = embedding 回填 */
  phase?: "lexical" | "vector";
  /** 后台向量构建失败时的可展示错误（不阻断词法检索） */
  error?: string;
}

/** 向量化抽象：实现方负责把文本批处理成等长 Float32 向量 */
export interface EmbeddingProvider {
  model: string;
  /** 建议批大小（IndexService 会按此分批） */
  batchSize?: number;
  embed(texts: string[]): Promise<Float32Array[]>;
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
  source: "fts" | "symbol" | "vector" | "hybrid";
}

const MAX_CHUNK_LINES = 800;
const BATCH_YIELD_EVERY = 20;
/** 内存向量索引上限：超过后截断加载（按 chunk 数与向量元素总量双重约束） */
const MAX_VECTOR_CHUNKS = 200_000;
const MAX_VECTOR_FLOATS = 60_000_000;
const DEFAULT_EMBED_BATCH = 32;
/** 单个 chunk 送去 embedding 的最大字符数（控制成本与上下文长度） */
const MAX_EMBED_CHARS = 8000;

interface VectorCache {
  model: string;
  ids: number[];
  vectors: Float32Array[];
  norms: Float32Array;
  dimensions: number;
  /** 达到上限意味着语料过大，语义检索关闭 */
  truncated: boolean;
}

export class IndexService {
  private vectorCache: VectorCache | null = null;

  constructor(
    private db: Db,
    private source: IndexFileSource,
    /** 可热替换：设置页修改配置后无需重建 IndexService */
    private getEmbedder: (() => EmbeddingProvider | null) | null = null,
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

    // 清旧数据（先 FTS 后 chunk，rowid 对齐）；文件变更使向量缓存失效
    this.vectorCache = null;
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

  /** 词法混合检索：FTS5 BM25 + 符号名命中融合 */
  search(query: string, k = 8): SearchHit[] {
    return searchHybrid(this.db, query, k);
  }

  /**
   * 语义增强检索：查询向量 + 内存余弦相似度，与词法结果做 RRF 融合。
   * 未配置 embedder / 无向量 / 调用失败时自动降级为纯词法检索。
   */
  async searchAsync(query: string, k = 8): Promise<SearchHit[]> {
    const provider = this.getEmbedder?.() ?? null;
    if (!provider) return this.search(query, k);
    try {
      const [queryVector] = await provider.embed([query.slice(0, MAX_EMBED_CHARS)]);
      if (!queryVector || queryVector.length === 0) return this.search(query, k);
      const vectorHits = this.vectorHits(provider.model, queryVector, 30);
      if (vectorHits.length === 0) return this.search(query, k);
      return fuseHits(this.search(query, 30), vectorHits, k);
    } catch {
      // 网络/端点异常不阻断阅读：静默降级到词法检索
      return this.search(query, k);
    }
  }

  /** 后台回填向量：仅处理缺失或模型不一致的 chunk，可重复调用（增量） */
  async buildVectors(onProgress?: (p: IndexProgress) => void): Promise<void> {
    const provider = this.getEmbedder?.() ?? null;
    if (!provider) return;
    const batchSize = Math.max(1, Math.min(128, provider.batchSize ?? DEFAULT_EMBED_BATCH));
    const total = Number(
      (
        this.db
          .prepare("SELECT COUNT(*) AS c FROM chunk WHERE embedding IS NULL OR embedding_model <> ?")
          .get(provider.model) as { c: number }
      ).c,
    );
    const select = this.db.prepare(
      `SELECT id, path, name, signature, content FROM chunk
       WHERE id > ? AND (embedding IS NULL OR embedding_model <> ?)
       ORDER BY id LIMIT ?`,
    );
    const update = this.db.prepare("UPDATE chunk SET embedding = ?, embedding_model = ? WHERE id = ?");

    let done = 0;
    let lastId = 0;
    for (;;) {
      const rows = select.all(lastId, provider.model, batchSize) as Array<{
        id: number;
        path: string;
        name: string | null;
        signature: string | null;
        content: string;
      }>;
      if (rows.length === 0) break;
      const vectors = await provider.embed(rows.map(embeddingTextOf));
      if (vectors.length !== rows.length) {
        throw new Error(`embedding 返回数量不匹配：${vectors.length}/${rows.length}`);
      }
      for (let i = 0; i < rows.length; i++) {
        const vec = vectors[i];
        if (!vec || vec.length === 0) continue;
        update.run(float32ToBlob(vec), provider.model, rows[i].id);
      }
      lastId = rows[rows.length - 1].id;
      done += rows.length;
      onProgress?.({
        done,
        total,
        current: rows[rows.length - 1].path,
        skipped: 0,
        phase: "vector",
      });
      await new Promise((r) => setImmediate(r));
    }
    this.vectorCache = null;
    onProgress?.({ done, total, current: "", skipped: 0, phase: "vector" });
  }

  /** 关闭向量检索或切换模型时清空存储 */
  clearVectors(): void {
    this.db.exec("UPDATE chunk SET embedding = NULL, embedding_model = NULL");
    this.vectorCache = null;
  }

  private vectorHits(model: string, query: Float32Array, limit: number): SearchHit[] {
    const cache = this.loadVectorCache(model);
    if (!cache || query.length !== cache.dimensions) return [];
    let queryNorm = 0;
    for (const v of query) queryNorm += v * v;
    queryNorm = Math.sqrt(queryNorm);
    if (queryNorm === 0) return [];

    const scored: Array<{ index: number; score: number }> = [];
    for (let i = 0; i < cache.vectors.length; i++) {
      const vec = cache.vectors[i];
      let dot = 0;
      for (let d = 0; d < vec.length; d++) dot += vec[d] * query[d];
      const score = dot / (queryNorm * (cache.norms[i] || 1));
      if (score > 0) scored.push({ index: i, score });
    }
    scored.sort((a, b) => b.score - a.score);

    const hits: SearchHit[] = [];
    for (const { index, score } of scored.slice(0, limit)) {
      const hit = chunkById(this.db, cache.ids[index]);
      if (hit) hits.push({ ...hit, score, source: "vector" });
    }
    return hits;
  }

  private loadVectorCache(model: string): VectorCache | null {
    if (this.vectorCache?.model === model) return this.vectorCache;
    const rows = this.db
      .prepare(
        `SELECT id, embedding FROM chunk
         WHERE embedding IS NOT NULL AND embedding_model = ?
         ORDER BY id DESC LIMIT ?`,
      )
      .all(model, MAX_VECTOR_CHUNKS + 1) as Array<{ id: number; embedding: Uint8Array }>;
    let truncated = rows.length > MAX_VECTOR_CHUNKS;
    const use = truncated ? rows.slice(0, MAX_VECTOR_CHUNKS) : rows;

    const ids: number[] = [];
    const vectors: Float32Array[] = [];
    let dimensions = 0;
    let totalFloats = 0;
    for (const row of use) {
      const vec = blobToFloat32(row.embedding);
      if (!vec || vec.length === 0) continue;
      if (dimensions === 0) dimensions = vec.length;
      if (vec.length !== dimensions) continue;
      if (totalFloats + vec.length > MAX_VECTOR_FLOATS) {
        truncated = true;
        break;
      }
      totalFloats += vec.length;
      ids.push(Number(row.id));
      vectors.push(vec);
    }
    if (ids.length === 0) {
      this.vectorCache = null;
      return null;
    }
    const norms = new Float32Array(vectors.length);
    for (let i = 0; i < vectors.length; i++) {
      let sum = 0;
      for (const v of vectors[i]) sum += v * v;
      norms[i] = Math.sqrt(sum);
    }
    this.vectorCache = { model, ids, vectors, norms, dimensions, truncated };
    return this.vectorCache;
  }

  /** 全部符号（RepoMap 用） */
  allSymbols(): ReturnType<typeof allTopSymbols> {
    return allTopSymbols(this.db);
  }

  /** 文件内全部符号 */
  symbolsInFile(relPath: string): ReturnType<typeof symbolsInFile> {
    return symbolsInFile(this.db, relPath);
  }

  stats(): { files: number; symbols: number; chunks: number; vectors: number } {
    const f = this.db.prepare("SELECT COUNT(*) AS c FROM file").get() as { c: number };
    const s = this.db.prepare("SELECT COUNT(*) AS c FROM symbol").get() as { c: number };
    const c = this.db.prepare("SELECT COUNT(*) AS c FROM chunk").get() as { c: number };
    const v = this.db
      .prepare("SELECT COUNT(*) AS c FROM chunk WHERE embedding IS NOT NULL")
      .get() as { c: number };
    return { files: Number(f.c), symbols: Number(s.c), chunks: Number(c.c), vectors: Number(v.c) };
  }
}

// ---------------------------------------------------------------- 工具

function embeddingTextOf(row: {
  name: string | null;
  signature: string | null;
  content: string;
}): string {
  const text = `${row.name ?? ""}\n${row.signature ?? ""}\n${row.content}`.slice(0, MAX_EMBED_CHARS);
  return text.trim() || "(empty)";
}

function float32ToBlob(vec: Float32Array): Uint8Array {
  return new Uint8Array(vec.buffer, vec.byteOffset, vec.byteLength);
}

function blobToFloat32(blob: Uint8Array): Float32Array | null {
  if (!blob || blob.byteLength < 4) return null;
  const count = Math.floor(blob.byteLength / 4);
  const out = new Float32Array(count);
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  for (let i = 0; i < count; i++) out[i] = view.getFloat32(i * 4, true);
  return out;
}

/** Reciprocal Rank Fusion：词法/向量两路召回按排名融合，避免分数尺度不一致 */
function fuseHits(lexical: SearchHit[], vector: SearchHit[], k: number): SearchHit[] {
  const merged = new Map<
    number,
    { hit: SearchHit; score: number; inLexical: boolean; inVector: boolean }
  >();
  lexical.forEach((hit, rank) => {
    merged.set(hit.chunkId, { hit, score: 1 / (60 + rank), inLexical: true, inVector: false });
  });
  vector.forEach((hit, rank) => {
    const entry = merged.get(hit.chunkId);
    if (entry) {
      entry.score += 1.2 / (60 + rank);
      entry.inVector = true;
    } else {
      merged.set(hit.chunkId, {
        hit,
        score: 1.2 / (60 + rank),
        inLexical: false,
        inVector: true,
      });
    }
  });
  return [...merged.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, k)
    .map((e) => ({
      ...e.hit,
      score: e.score,
      source: e.inLexical && e.inVector ? "hybrid" : e.hit.source,
    }));
}
