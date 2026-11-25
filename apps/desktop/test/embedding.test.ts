/**
 * HttpEmbedder：OpenAI 兼容协议、批处理、鉴权、错误与响应解析。
 */
import { createServer, type AddressInfo, type Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEmbedder, HttpEmbedder, testEmbedding } from "../src/main/embedding";

interface Recorded {
  url?: string;
  auth?: string;
  model?: string;
  input: string[];
}

let server: Server;
let mode: "ok" | "error" | "short" | "native" = "ok";
let recorded: Recorded[] = [];

function endpoint(): string {
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}/v1`;
}

beforeEach(async () => {
  mode = "ok";
  recorded = [];
  server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const parsed = JSON.parse(body) as { model?: string; input?: string[] };
    const input = parsed.input ?? [];
    recorded.push({
      url: req.url,
      auth: req.headers.authorization,
      model: parsed.model,
      input,
    });
    if (mode === "error") {
      res.writeHead(500, { "Content-Type": "text/plain" });
      res.end("boom");
      return;
    }
    const data = input.map((text, index) => ({
      index,
      embedding: text.includes("beta") ? [0, 1] : [1, 0],
    }));
    if (mode === "native" && data.length === 1) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ embedding: [1, 0] }));
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ data: mode === "short" ? data.slice(0, -1) : data }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("HttpEmbedder", () => {
  it("按批大小分批并解析 OpenAI 响应", async () => {
    const embedder = new HttpEmbedder({
      endpoint: endpoint(),
      model: "test-model",
      batchSize: 2,
      apiKey: "sk-test",
    });
    const vectors = await embedder.embed(["alpha", "beta", "alpha2", "beta2", "alpha3"]);
    expect(vectors).toHaveLength(5);
    expect([...vectors[0]]).toEqual([1, 0]);
    expect([...vectors[1]]).toEqual([0, 1]);
    expect(recorded.map((r) => r.input.length)).toEqual([2, 2, 1]);
    expect(recorded.every((r) => r.url === "/v1/embeddings")).toBe(true);
    expect(recorded.every((r) => r.model === "test-model")).toBe(true);
    expect(recorded.every((r) => r.auth === "Bearer sk-test")).toBe(true);
  });

  it("兼容 Ollama 原生单条 {embedding} 响应", async () => {
    mode = "native";
    const embedder = new HttpEmbedder({ endpoint: endpoint(), model: "m", batchSize: 1 });
    const [vec] = await embedder.embed(["alpha"]);
    expect([...vec]).toEqual([1, 0]);
    expect(recorded[0].auth).toBeUndefined();
  });

  it("HTTP 错误与数量不匹配会抛错", async () => {
    const embedder = new HttpEmbedder({ endpoint: endpoint(), model: "m", batchSize: 2 });
    mode = "error";
    await expect(embedder.embed(["a", "b"])).rejects.toThrow(/HTTP 500/);
    mode = "short";
    await expect(embedder.embed(["a", "b"])).rejects.toThrow(/数量不匹配/);
  });

  it("createEmbedder 仅在启用且配置完整时创建", () => {
    expect(
      createEmbedder({ enabled: false, endpoint: endpoint(), model: "m", batchSize: 32, apiKey: null }),
    ).toBeNull();
    expect(
      createEmbedder({ enabled: true, endpoint: "", model: "m", batchSize: 32, apiKey: null }),
    ).toBeNull();
    expect(
      createEmbedder({ enabled: true, endpoint: endpoint(), model: "m", batchSize: 32, apiKey: null }),
    ).toBeInstanceOf(HttpEmbedder);
  });

  it("testEmbedding 返回维度与可读结果", async () => {
    const ok = await testEmbedding({
      enabled: true,
      endpoint: endpoint(),
      model: "m",
      batchSize: 1,
      apiKey: null,
    });
    expect(ok).toMatchObject({ ok: true, dimensions: 2 });
    expect(ok.message).toContain("连接成功");
  });
});
