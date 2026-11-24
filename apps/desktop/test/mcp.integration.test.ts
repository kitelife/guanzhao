/**
 * MCP server 真实集成测试：SDK Client + StdioClientTransport 拉起打包产物，
 * 协议级验证 search_code / get_symbols / read_scope。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, IndexService, type IndexFileSource } from "@guanzhao/indexer";

const appRoot = path.resolve(import.meta.dirname, "..");
let root: string;
let client: Client;
let transport: StdioClientTransport;

beforeAll(async () => {
  // 1. 构建 MCP server 产物
  execFileSync(process.execPath, [path.join(appRoot, "scripts/build-mcp.mjs")], {
    cwd: appRoot,
    stdio: "pipe",
  });

  // 2. 准备临时项目 + 索引
  root = fs.mkdtempSync(path.join(os.tmpdir(), "gz-mcp-"));
  fs.writeFileSync(
    path.join(root, "foo.ts"),
    "export function greetUser(name: string): string {\n  return `hello ${name}`;\n}\n",
  );
  const dbPath = path.join(root, "index.db");
  const db = openDb(dbPath);
  const source: IndexFileSource = {
    async listFiles() {
      const st = fs.statSync(path.join(root, "foo.ts"));
      return [{ path: "foo.ts", mtime: st.mtimeMs, size: st.size }];
    },
    async readFile(rel) {
      return fs.readFileSync(path.join(root, rel), "utf8");
    },
  };
  await new IndexService(db, source).build();
  db.close();

  // 3. 拉起 MCP server
  transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(appRoot, "out/mcp-server.mjs")],
    env: {
      ...process.env,
      GUANZHAO_INDEX_DB: dbPath,
      GUANZHAO_WORKSPACE: root,
    },
  });
  client = new Client({ name: "test-client", version: "0.0.1" });
  await client.connect(transport);
}, 120_000);

afterAll(async () => {
  await client?.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("guanzhao-code MCP server", () => {
  it("列出全部只读工具", async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual(["get_symbols", "project_info", "read_scope", "search_code"]);
  });

  it("search_code 命中索引内容", async () => {
    const res = await client.callTool({
      name: "search_code",
      arguments: { query: "greetUser" },
    });
    const out = (res.content as Array<{ text: string }>).map((c) => c.text).join("\n");
    expect(out).toContain("greetUser");
    expect(out).toContain("foo.ts");
  });

  it("get_symbols 返回文件大纲", async () => {
    const res = await client.callTool({
      name: "get_symbols",
      arguments: { path: "foo.ts" },
    });
    const out = (res.content as Array<{ text: string }>).map((c) => c.text).join("\n");
    expect(out).toContain("greetUser");
    expect(out).toContain("L1-");
  });

  it("read_scope 按行读取且有越界防护", async () => {
    const res = await client.callTool({
      name: "read_scope",
      arguments: { path: "foo.ts", startLine: 0, endLine: 1 },
    });
    const out = (res.content as Array<{ text: string }>).map((c) => c.text).join("\n");
    expect(out).toContain("greetUser");

    // MCP 工具错误以 isError 结果返回（不抛异常）
    const bad = await client.callTool({
      name: "read_scope",
      arguments: { path: "../etc/passwd", startLine: 0, endLine: 1 },
    });
    expect(bad.isError).toBe(true);
    const errText = (bad.content as Array<{ text: string }>).map((c) => c.text).join("\n");
    expect(errText).toContain("越界");
  });

  it("project_info 给出索引统计", async () => {
    const res = await client.callTool({ name: "project_info", arguments: {} });
    const out = (res.content as Array<{ text: string }>).map((c) => c.text).join("\n");
    expect(out).toContain("1 个文件");
    expect(out).toContain("个符号");
  });
});
