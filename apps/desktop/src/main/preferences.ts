/**
 * 应用偏好（M4）—— ContextProvider 启停 + Embedding 配置。
 * 存储于 userData/preferences.json；与项目数据（笔记/索引）分离。
 * API Key 通过注入的 SecretCodec（生产环境 = Electron safeStorage）加密后落盘。
 */
import fs from "node:fs";
import path from "node:path";
import type { EmbeddingConfigPatch } from "@guanzhao/protocol";

export interface SecretCodec {
  encrypt(plain: string): string;
  decrypt(encoded: string): string;
}

export interface EmbeddingPreferences {
  enabled: boolean;
  endpoint: string;
  model: string;
  batchSize: number;
  apiKey: string | null;
}

export interface AppPreferences {
  /** 被用户关闭的 ContextProvider id */
  disabledContextProviders: string[];
  embedding: EmbeddingPreferences;
}

const DEFAULT_EMBEDDING: EmbeddingPreferences = {
  enabled: false,
  endpoint: "http://localhost:11434/v1",
  model: "nomic-embed-text",
  batchSize: 32,
  apiKey: null,
};

interface PreferencesFile {
  disabledContextProviders?: unknown;
  embedding?: {
    enabled?: unknown;
    endpoint?: unknown;
    model?: unknown;
    batchSize?: unknown;
    apiKeyEnc?: unknown;
    /** 兼容未加密的旧字段 */
    apiKey?: unknown;
  };
}

export class PreferencesStore {
  private data: AppPreferences;
  private readonly filePath: string;
  private readonly codec: SecretCodec | null;

  constructor(userDataDir: string, codec: SecretCodec | null = null) {
    this.filePath = path.join(userDataDir, "preferences.json");
    this.codec = codec;
    this.data = this.load();
  }

  get disabledContextProviders(): string[] {
    return [...this.data.disabledContextProviders];
  }

  get embeddingSettings(): EmbeddingPreferences {
    return { ...this.data.embedding };
  }

  get hasEmbeddingApiKey(): boolean {
    return Boolean(this.data.embedding.apiKey);
  }

  /** 供 createEmbedder 使用；未启用时仍返回配置（由调用方判断 enabled） */
  get embeddingOptions(): EmbeddingPreferences {
    return { ...this.data.embedding };
  }

  setProviderEnabled(id: string, enabled: boolean): void {
    const set = new Set(this.data.disabledContextProviders);
    if (enabled) set.delete(id);
    else set.add(id);
    this.data.disabledContextProviders = [...set];
    this.save();
  }

  setEmbeddingConfig(patch: EmbeddingConfigPatch): void {
    const next: EmbeddingPreferences = { ...this.data.embedding };
    if (patch.enabled !== undefined) next.enabled = patch.enabled;
    if (patch.endpoint !== undefined) {
      const endpoint = patch.endpoint.trim();
      if (endpoint && !/^https?:\/\//i.test(endpoint)) {
        throw new Error("Embedding endpoint 需以 http:// 或 https:// 开头");
      }
      next.endpoint = endpoint;
    }
    if (patch.model !== undefined) next.model = patch.model.trim();
    if (patch.batchSize !== undefined) {
      next.batchSize = Math.max(1, Math.min(128, Math.floor(patch.batchSize) || 32));
    }
    if (patch.apiKey !== undefined) {
      next.apiKey = patch.apiKey && patch.apiKey.trim() ? patch.apiKey.trim() : null;
    }
    this.data.embedding = next;
    this.save();
  }

  private load(): AppPreferences {
    const defaults: AppPreferences = {
      disabledContextProviders: [],
      embedding: { ...DEFAULT_EMBEDDING },
    };
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as PreferencesFile;
      const disabled = Array.isArray(raw.disabledContextProviders)
        ? raw.disabledContextProviders.filter((v): v is string => typeof v === "string")
        : [];
      const e = raw.embedding;
      const embedding: EmbeddingPreferences = { ...DEFAULT_EMBEDDING };
      if (e) {
        if (typeof e.enabled === "boolean") embedding.enabled = e.enabled;
        if (typeof e.endpoint === "string") embedding.endpoint = e.endpoint;
        if (typeof e.model === "string") embedding.model = e.model;
        if (typeof e.batchSize === "number") embedding.batchSize = clampBatch(e.batchSize);
        const secret =
          typeof e.apiKeyEnc === "string" ? decode(this.codec, e.apiKeyEnc) : typeof e.apiKey === "string" ? e.apiKey : null;
        embedding.apiKey = secret && secret.trim() ? secret : null;
      }
      return { disabledContextProviders: disabled, embedding };
    } catch {
      return defaults;
    }
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const { embedding } = this.data;
    const file: PreferencesFile = {
      disabledContextProviders: this.data.disabledContextProviders,
      embedding: {
        enabled: embedding.enabled,
        endpoint: embedding.endpoint,
        model: embedding.model,
        batchSize: embedding.batchSize,
        apiKeyEnc: embedding.apiKey ? encode(this.codec, embedding.apiKey) : null,
      },
    };
    const tmp = `${this.filePath}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, `${JSON.stringify(file, null, 2)}\n`, "utf8");
    fs.renameSync(tmp, this.filePath);
  }
}

function clampBatch(n: number): number {
  return Math.max(1, Math.min(128, Math.floor(n) || 32));
}

function encode(codec: SecretCodec | null, value: string): string {
  return codec ? codec.encrypt(value) : value;
}

function decode(codec: SecretCodec | null, value: string): string {
  try {
    return codec ? codec.decrypt(value) : value;
  } catch {
    return "";
  }
}
