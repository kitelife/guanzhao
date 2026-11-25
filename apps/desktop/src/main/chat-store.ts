/**
 * ChatStore —— 会话索引（设计文档 6.1）。
 * 消息真相源在 pi 侧 JSONL；此库存索引与快照：会话列表、问题/回答摘要、AskScope/context 快照。
 */
import { DatabaseSync } from "node:sqlite";

const DDL = `
CREATE TABLE IF NOT EXISTS chat_session (
  id TEXT PRIMARY KEY,
  workspace_id TEXT,
  title TEXT,
  pi_session_path TEXT,
  created_at INTEGER
);
CREATE TABLE IF NOT EXISTS chat_message_index (
  id TEXT PRIMARY KEY,
  session_id TEXT,
  role TEXT,
  content TEXT,
  scope_json TEXT,
  context_json TEXT,
  created_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_msg_session ON chat_message_index(session_id);
`;

export interface StoredSession {
  id: string;
  title: string;
  createdAt: number;
}

export interface StoredMessage {
  id: string;
  role: string;
  content: string;
  scopeJson: string | null;
  createdAt: number;
}

export class ChatStore {
  private db: DatabaseSync;

  constructor(dbPath: string) {
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec(DDL);
  }

  upsertSession(id: string, workspaceId: string, title: string, piSessionPath = ""): void {
    this.db
      .prepare(
        "INSERT OR REPLACE INTO chat_session (id, workspace_id, title, pi_session_path, created_at) VALUES (?,?,?,?,?)",
      )
      .run(id, workspaceId, title.slice(0, 80), piSessionPath, Date.now());
  }

  addMessage(msg: {
    id: string;
    sessionId: string;
    role: string;
    content: string;
    scopeJson?: string;
    contextJson?: string;
  }): void {
    this.db
      .prepare(
        "INSERT OR REPLACE INTO chat_message_index (id, session_id, role, content, scope_json, context_json, created_at) VALUES (?,?,?,?,?,?,?)",
      )
      .run(msg.id, msg.sessionId, msg.role, msg.content, msg.scopeJson ?? null, msg.contextJson ?? null, Date.now());
  }

  listSessions(workspaceId: string): StoredSession[] {
    return this.db
      .prepare(
        "SELECT id, title, created_at AS createdAt FROM chat_session WHERE workspace_id = ? ORDER BY created_at DESC",
      )
      .all(workspaceId) as unknown as StoredSession[];
  }

  listMessages(sessionId: string): StoredMessage[] {
    return this.db
      .prepare(
        "SELECT id, role, content, scope_json AS scopeJson, created_at AS createdAt FROM chat_message_index WHERE session_id = ? ORDER BY created_at",
      )
      .all(sessionId) as unknown as StoredMessage[];
  }

  close(): void {
    this.db.close();
  }
}
