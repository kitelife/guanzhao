/**
 * PreferencesStore：Embedding 配置默认值、持久化、Key 加密与清除。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PreferencesStore, type SecretCodec } from "../src/main/preferences";

const codec: SecretCodec = {
  encrypt: (plain) => `enc:${Buffer.from(plain, "utf8").toString("base64")}`,
  decrypt: (encoded) =>
    encoded.startsWith("enc:") ? Buffer.from(encoded.slice(4), "base64").toString("utf8") : encoded,
};

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "gz-prefs-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("PreferencesStore / embedding", () => {
  it("默认禁用并指向本地 Ollama", () => {
    const store = new PreferencesStore(dir, codec);
    expect(store.embeddingSettings).toMatchObject({
      enabled: false,
      endpoint: "http://localhost:11434/v1",
      model: "nomic-embed-text",
      batchSize: 32,
      apiKey: null,
    });
    expect(store.hasEmbeddingApiKey).toBe(false);
  });

  it("保存配置、加密 Key 并 reload 还原", () => {
    const store = new PreferencesStore(dir, codec);
    store.setEmbeddingConfig({
      enabled: true,
      endpoint: "https://api.example.com/v1",
      model: "text-embedding-3-small",
      batchSize: 999,
      apiKey: "sk-secret",
    });
    expect(store.embeddingSettings.batchSize).toBe(128);
    expect(store.embeddingSettings.apiKey).toBe("sk-secret");
    expect(store.hasEmbeddingApiKey).toBe(true);

    const raw = fs.readFileSync(path.join(dir, "preferences.json"), "utf8");
    expect(raw).not.toContain("sk-secret");
    expect(raw).toContain("apiKeyEnc");

    const reloaded = new PreferencesStore(dir, codec);
    expect(reloaded.embeddingSettings).toMatchObject({
      enabled: true,
      endpoint: "https://api.example.com/v1",
      model: "text-embedding-3-small",
      batchSize: 128,
      apiKey: "sk-secret",
    });
  });

  it("apiKey=null 清除；非法 endpoint 拒绝", () => {
    const store = new PreferencesStore(dir, codec);
    store.setEmbeddingConfig({ apiKey: "sk-x" });
    store.setEmbeddingConfig({ apiKey: null });
    expect(store.hasEmbeddingApiKey).toBe(false);

    expect(() => store.setEmbeddingConfig({ endpoint: "ftp://x" })).toThrow(/http/);
  });

  it("兼容旧版明文 apiKey 字段", () => {
    fs.writeFileSync(
      path.join(dir, "preferences.json"),
      JSON.stringify({ embedding: { enabled: true, apiKey: "legacy-key" } }),
    );
    const store = new PreferencesStore(dir, codec);
    expect(store.embeddingSettings.apiKey).toBe("legacy-key");
    expect(store.embeddingSettings.enabled).toBe(true);
  });
});
