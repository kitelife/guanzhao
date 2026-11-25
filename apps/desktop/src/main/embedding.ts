/**
 * Embedding 客户端（M4）—— OpenAI 兼容 `/embeddings` 协议。
 * 兼容 Ollama（`http://localhost:11434/v1`）、LM Studio、OpenAI、各类兼容网关。
 * 注意：启用后代码块内容会发送到该端点做向量化，属于用户显式开启的行为。
 */
import type { EmbeddingProvider } from "@guanzhao/indexer";
import type { EmbeddingTestResult } from "@guanzhao/protocol";

export interface EmbeddingOptions {
  enabled: boolean;
  endpoint: string;
  model: string;
  batchSize: number;
  apiKey: string | null;
}

export interface EmbeddingClientOptions {
  endpoint: string;
  model: string;
  batchSize?: number;
  apiKey?: string | null;
}

interface EmbeddingPayload {
  data?: Array<{ embedding?: unknown; index?: number }>;
  embeddings?: unknown;
  /** 部分 Ollama 原生响应：单条 embedding */
  embedding?: unknown;
}

export class HttpEmbedder implements EmbeddingProvider {
  readonly model: string;
  readonly batchSize: number;
  private readonly url: string;
  private readonly apiKey: string | null;

  constructor(opts: EmbeddingClientOptions) {
    this.model = opts.model;
    this.batchSize = clampBatch(opts.batchSize ?? 32);
    this.url = embeddingsUrl(opts.endpoint);
    this.apiKey = opts.apiKey?.trim() ? opts.apiKey.trim() : null;
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    if (texts.length === 0) return [];
    const out: Float32Array[] = [];
    for (let i = 0; i < texts.length; i += this.batchSize) {
      out.push(...(await this.embedBatch(texts.slice(i, i + this.batchSize))));
    }
    return out;
  }

  private async embedBatch(batch: string[]): Promise<Float32Array[]> {
    const res = await fetch(this.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}),
      },
      body: JSON.stringify({ model: this.model, input: batch }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(`embedding 请求失败（HTTP ${res.status}）${detail ? `：${detail.slice(0, 300)}` : ""}`);
    }
    const payload = (await res.json()) as EmbeddingPayload;
    const raw = extractVectors(payload);
    if (raw.length !== batch.length) {
      throw new Error(`embedding 返回数量不匹配：期望 ${batch.length}，实际 ${raw.length}`);
    }
    return raw.map((vec, i) => toFloat32(vec, i));
  }
}

/** 配置有效时创建客户端；否则返回 null（语义检索降级） */
export function createEmbedder(opts: EmbeddingOptions | null): HttpEmbedder | null {
  if (!opts?.enabled || !opts.endpoint.trim() || !opts.model.trim()) return null;
  return new HttpEmbedder({
    endpoint: opts.endpoint,
    model: opts.model,
    batchSize: opts.batchSize,
    apiKey: opts.apiKey,
  });
}

export async function testEmbedding(opts: EmbeddingOptions): Promise<EmbeddingTestResult> {
  if (!opts.endpoint.trim() || !opts.model.trim()) {
    return { ok: false, message: "请先填写 endpoint 与 model" };
  }
  try {
    const embedder = new HttpEmbedder({
      endpoint: opts.endpoint,
      model: opts.model,
      batchSize: 1,
      apiKey: opts.apiKey,
    });
    const [vec] = await embedder.embed(["观照 embedding connectivity test"]);
    return { ok: true, dimensions: vec.length, message: `连接成功（${vec.length} 维）` };
  } catch (err) {
    return { ok: false, message: (err as Error).message };
  }
}

// ---------------------------------------------------------------- 工具

function embeddingsUrl(endpoint: string): string {
  const base = endpoint.trim().replace(/\/+$/, "");
  return base.endsWith("/embeddings") ? base : `${base}/embeddings`;
}

function clampBatch(n: number): number {
  return Math.max(1, Math.min(128, Math.floor(n) || 32));
}

function extractVectors(payload: EmbeddingPayload): unknown[] {
  if (Array.isArray(payload.data)) {
    return [...payload.data]
      .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
      .map((d) => d.embedding);
  }
  if (Array.isArray(payload.embeddings)) return payload.embeddings;
  if (Array.isArray(payload.embedding)) return [payload.embedding];
  throw new Error("无法解析 embedding 响应（缺少 data/embeddings 字段）");
}

function toFloat32(raw: unknown, index: number): Float32Array {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error(`第 ${index + 1} 条 embedding 为空或格式错误`);
  }
  const vec = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    const value = raw[i];
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error(`第 ${index + 1} 条 embedding 含非数值元素`);
    }
    vec[i] = value;
  }
  return vec;
}
