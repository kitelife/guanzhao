/**
 * guanzhao-code MCP server —— 只读代码工具（设计文档 5.7）。
 * 独立 Node 进程（stdio），直读共享 SQLite 索引 + 文件系统，不回连主进程。
 * 通过环境变量注入配置：GUANZHAO_INDEX_DB / GUANZHAO_WORKSPACE。
 */
import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { openDb } from "@guanzhao/indexer/db";
import { searchHybrid, snippetOf, symbolsInFile } from "@guanzhao/indexer/queries";

const INDEX_DB = process.env.GUANZHAO_INDEX_DB;
const WORKSPACE = process.env.GUANZHAO_WORKSPACE;

if (!INDEX_DB || !WORKSPACE) {
  console.error("缺少环境变量 GUANZHAO_INDEX_DB / GUANZHAO_WORKSPACE");
  process.exit(1);
}

const db = openDb(INDEX_DB);

/** 目录穿越防护 */
function resolveInWorkspace(rel: string): string {
  const abs = path.resolve(WORKSPACE!, rel);
  if (abs !== WORKSPACE && !abs.startsWith(WORKSPACE! + path.sep)) {
    throw new Error(`路径越界: ${rel}`);
  }
  return abs;
}

function text(content: string) {
  return { content: [{ type: "text" as const, text: content }] };
}

const server = new McpServer({ name: "guanzhao-code", version: "0.1.0" });

server.registerTool(
  "search_code",
  {
    title: "搜索代码",
    description:
      "在当前代码库中混合检索代码（关键词 BM25 + 符号名命中），返回最相关的代码块，含路径与行号范围。用于主动查找相关实现。",
    inputSchema: {
      query: z.string().describe("检索关键词、符号名或问题描述"),
      limit: z.number().int().min(1).max(20).optional().describe("返回条数，默认 8"),
    },
  },
  async ({ query, limit }) => {
    const hits = searchHybrid(db, query, limit ?? 8);
    if (hits.length === 0) return text(`未找到与「${query}」相关的代码。`);
    const body = hits
      .map(
        (h, i) =>
          `### ${i + 1}. [${h.path}:${h.startLine + 1}-${h.endLine + 1}]${h.name ? ` ${h.name}` : ""}\n${h.signature ? `\`${h.signature}\`\n` : ""}\n\`\`\`\n${h.snippet}\n\`\`\``,
      )
      .join("\n\n");
    return text(body);
  },
);

server.registerTool(
  "get_symbols",
  {
    title: "查询文件符号",
    description: "列出指定文件的结构大纲（类/函数/方法及其行号范围），用于了解文件组织或定位代码。",
    inputSchema: {
      path: z.string().describe("相对项目根的文件路径，例如 src/main.ts"),
    },
  },
  async ({ path: rel }) => {
    const symbols = symbolsInFile(db, rel);
    if (symbols.length === 0) return text(`文件 ${rel} 无已索引符号（可能未索引或不支持该语言）。`);
    const body = symbols
      .map((s) => `- [${s.kind}] ${s.signature} — ${s.name} (L${s.startLine + 1}-${s.endLine + 1})`)
      .join("\n");
    return text(`## ${rel} 符号\n\n${body}`);
  },
);

server.registerTool(
  "read_scope",
  {
    title: "按范围精读代码",
    description: "读取指定文件的行范围（闭区间，0-based），配合 search_code/get_symbols 的行号使用。单次最多 400 行。",
    inputSchema: {
      path: z.string().describe("相对项目根的文件路径"),
      startLine: z.number().int().min(0).describe("起始行（0-based）"),
      endLine: z.number().int().min(0).describe("结束行（0-based，含）"),
    },
  },
  async ({ path: rel, startLine, endLine }) => {
    if (endLine < startLine) return text("endLine 需大于等于 startLine。");
    if (endLine - startLine > 400) return text("范围超过 400 行，请缩小范围或分次读取。");
    const abs = resolveInWorkspace(rel);
    const lines = fs.readFileSync(abs, "utf8").split("\n");
    const slice = lines.slice(startLine, endLine + 1).join("\n");
    return text(`### [${rel}:${startLine + 1}-${Math.min(endLine + 1, lines.length)}]\n\n\`\`\`\n${slice}\n\`\`\``);
  },
);

// 说明性指令：随 server 连接注入系统提示
server.registerTool(
  "project_info",
  {
    title: "项目索引信息",
    description: "返回当前代码库索引的统计信息（文件/符号/代码块数量），用于判断索引是否就绪。",
    inputSchema: {},
  },
  async () => {
    const f = db.prepare("SELECT COUNT(*) AS c FROM file").get() as { c: number };
    const s = db.prepare("SELECT COUNT(*) AS c FROM symbol").get() as { c: number };
    const c = db.prepare("SELECT COUNT(*) AS c FROM chunk").get() as { c: number };
    return text(`项目索引：${f.c} 个文件 / ${s.c} 个符号 / ${c.c} 个代码块。`);
  },
);

void snippetOf; // 保持与 queries 的对称导入（保留给后续工具）

const transport = new StdioServerTransport();
await server.connect(transport);
console.error("guanzhao-code MCP server 已启动（stdio）");
