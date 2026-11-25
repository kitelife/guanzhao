/**
 * pi 会话 JSONL 完整回放（M4）。
 *
 * pi 以 append-only 树形 JSONL 落盘会话（header + entries，entry 带 id/parentId）。
 * 本模块只依赖文件格式、不依赖 pi 运行时：读取 → 从叶子回溯分支 → 投影为渲染端消息，
 * 包含文本、思考、工具调用/结果与压缩摘要。
 */
import fs from "node:fs";
import path from "node:path";
import type { ReplayMessage, ReplayToolCall, SessionReplay } from "@guanzhao/protocol";

interface RawRecord {
  [key: string]: unknown;
}

interface RawHeader {
  type: "session";
  id?: string;
  timestamp?: string;
  cwd?: string;
}

export interface ParsedSession {
  piSessionId?: string;
  title: string;
  createdAt?: number;
  messages: ReplayMessage[];
  usage: { input: number; output: number; total: number; cost: number };
}

const MAX_TOOL_ARGS = 2000;

/** 定位会话文件：优先已知路径，否则按文件名/header id 扫描 sessionDir（pi 显式 --session-dir 时是平铺的） */
export function findSessionFile(
  sessionDir: string,
  sessionId: string,
  knownPath?: string | null,
): string | null {
  if (knownPath && fs.existsSync(knownPath)) return knownPath;
  try {
    for (const file of fs.readdirSync(sessionDir)) {
      if (!file.endsWith(".jsonl")) continue;
      const full = path.join(sessionDir, file);
      if (file.endsWith(`_${sessionId}.jsonl`)) return full;
      const header = readHeader(full);
      if (header?.id === sessionId) return full;
    }
  } catch {
    /* sessionDir 不存在 */
  }
  return null;
}

export function readHeader(filePath: string): RawHeader | null {
  try {
    const fd = fs.openSync(filePath, "r");
    try {
      const buf = Buffer.alloc(4096);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      const firstLine = buf.toString("utf8", 0, n).split("\n")[0];
      const parsed = JSON.parse(firstLine) as RawRecord;
      return parsed.type === "session" ? (parsed as unknown as RawHeader) : null;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

export function replaySessionFile(filePath: string): ParsedSession {
  const text = fs.readFileSync(filePath, "utf8");
  return parseSessionJsonl(text);
}

/** 纯函数：JSONL 文本 → 回放数据（测试可直接喂样本） */
export function parseSessionJsonl(text: string): ParsedSession {
  const lines = text.split("\n").filter((l) => l.trim().length > 0);
  let header: RawHeader | null = null;
  const entries: RawRecord[] = [];
  for (const line of lines) {
    let rec: RawRecord;
    try {
      rec = JSON.parse(line) as RawRecord;
    } catch {
      continue;
    }
    if (rec.type === "session") {
      header = rec as unknown as RawHeader;
      continue;
    }
    // 非 header 的条目必须带 id 才能参与分支回溯
    if (typeof rec.id === "string") entries.push(rec);
  }

  const usage = { input: 0, output: 0, total: 0, cost: 0 };
  const byId = new Map<string, RawRecord>();
  for (const e of entries) byId.set(e.id as string, e);

  const ordered = resolveBranch(entries, byId);
  const messages: ReplayMessage[] = [];
  let title = "";
  const headerTime = header?.timestamp ? Date.parse(header.timestamp) : Number.NaN;
  const createdAt = Number.isFinite(headerTime) ? headerTime : undefined;

  for (const entry of ordered) {
    const type = entry.type;
    const ts = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : Date.now();
    if (type === "session_info") {
      const name = typeof entry.name === "string" ? entry.name.trim() : "";
      if (name) title = name;
      continue;
    }
    if (type === "message") {
      const msg = asRecord(entry.message);
      if (!msg) continue;
      const role = msg.role;
      if (role === "user") {
        const content = textOf(msg.content);
        if (content.trim()) {
          if (!title) title = content.trim().slice(0, 80);
          messages.push({ id: entry.id as string, role: "user", content, timestamp: ts });
        }
      } else if (role === "assistant") {
        const blocks = Array.isArray(msg.content) ? msg.content : [];
        const content = blocks
          .map((b) => (asRecord(b)?.type === "text" ? String(asRecord(b)!.text ?? "") : ""))
          .filter(Boolean)
          .join("\n");
        const thinking = blocks
          .map((b) => (asRecord(b)?.type === "thinking" ? String(asRecord(b)!.thinking ?? "") : ""))
          .filter(Boolean)
          .join("\n");
        const toolCalls: ReplayToolCall[] = [];
        for (const b of blocks) {
          const block = asRecord(b);
          if (block?.type !== "toolCall") continue;
          toolCalls.push({
            id: String(block.id ?? ""),
            name: String(block.name ?? "tool"),
            arguments: block.arguments === undefined ? undefined : truncateJson(block.arguments),
          });
        }
        const u = asRecord(msg.usage);
        if (u) {
          usage.input += num(u.input);
          usage.output += num(u.output);
          usage.total += num(u.totalTokens);
          usage.cost += num(asRecord(u.cost)?.total);
        }
        messages.push({
          id: entry.id as string,
          role: "assistant",
          content,
          ...(thinking ? { thinking } : {}),
          ...(toolCalls.length > 0 ? { toolCalls } : {}),
          ...(typeof msg.model === "string" ? { model: msg.model } : {}),
          timestamp: typeof msg.timestamp === "number" ? msg.timestamp : ts,
        });
      } else if (role === "toolResult") {
        messages.push({
          id: entry.id as string,
          role: "toolResult",
          content: textOf(msg.content),
          toolName: typeof msg.toolName === "string" ? msg.toolName : undefined,
          isError: msg.isError === true,
          timestamp: typeof msg.timestamp === "number" ? msg.timestamp : ts,
        });
      } else if (role === "system") {
        const content = textOf(msg.content);
        if (content.trim()) {
          messages.push({ id: entry.id as string, role: "system", content, timestamp: ts });
        }
      }
      continue;
    }
    if (type === "compaction" && typeof entry.summary === "string") {
      messages.push({
        id: entry.id as string,
        role: "system",
        content: `【上下文压缩】${truncateText(entry.summary, 800)}`,
        timestamp: ts,
      });
      continue;
    }
    if (type === "branch_summary" && typeof entry.summary === "string") {
      messages.push({
        id: entry.id as string,
        role: "system",
        content: `【分支摘要】${truncateText(entry.summary, 800)}`,
        timestamp: ts,
      });
      continue;
    }
    if (type === "custom_message" && entry.display !== false) {
      const content = textOf(entry.content);
      if (content.trim()) {
        messages.push({ id: entry.id as string, role: "system", content, timestamp: ts });
      }
    }
  }

  return {
    piSessionId: header?.id,
    title: title || "未命名会话",
    createdAt,
    messages,
    usage,
  };
}

/** 从最后一条 entry 沿 parentId 回溯出当前分支；无树信息时退回文件顺序 */
function resolveBranch(entries: RawRecord[], byId: Map<string, RawRecord>): RawRecord[] {
  if (entries.length === 0) return [];
  let current: RawRecord | undefined = entries[entries.length - 1];
  const chain: RawRecord[] = [];
  const seen = new Set<string>();
  while (current) {
    const id = current.id as string;
    if (seen.has(id)) break;
    seen.add(id);
    chain.push(current);
    const parentId = current.parentId;
    if (typeof parentId !== "string" || parentId.length === 0) break;
    current = byId.get(parentId);
  }
  // 链上没有消息（例如末尾是孤立元数据条目）时退回文件顺序，避免回放为空
  if (chain.length === 0 || !chain.some((e) => e.type === "message")) return entries;
  return chain.reverse();
}

function asRecord(value: unknown): RawRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as RawRecord)
    : null;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      const block = asRecord(part);
      if (!block) return "";
      if (block.type === "text") return String(block.text ?? "");
      if (block.type === "image") return "[图片]";
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

function truncateJson(value: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(value);
  } catch {
    text = String(value);
  }
  return truncateText(text, MAX_TOOL_ARGS);
}

function truncateText(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…（已截断）`;
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** ChatStore 索引兜底：没有 JSONL 时仍可浏览问题/回答 */
export function replayFromIndex(
  sessionId: string,
  title: string,
  messages: Array<{ id: string; role: string; content: string; createdAt: number }>,
): SessionReplay {
  return {
    sessionId,
    title,
    fromIndex: true,
    messages: messages.map((m) => ({
      id: m.id,
      role: m.role === "user" ? "user" : "assistant",
      content: m.content,
      timestamp: m.createdAt,
    })),
  };
}
