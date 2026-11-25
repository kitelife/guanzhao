/**
 * NotesStore —— 笔记/标注的项目侧持久化（M4，设计文档 P2 需求）。
 * 存储位置：`<项目根>/.guanzhao/notes.json`，随代码库一起版本化/共享。
 * 写入采用临时文件 + rename 的原子替换，避免半截文件；损坏时降级为空集。
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  CodeNoteSchema,
  type CodeNote,
  type NoteAnchor,
  type NoteCreateInput,
  type NoteUpdateInput,
} from "@guanzhao/protocol";

const NOTES_DIR = ".guanzhao";
const NOTES_FILE = "notes.json";
const FILE_VERSION = 1;

interface NotesFile {
  version: number;
  notes: CodeNote[];
}

export class NotesStore {
  private root: string | null = null;
  private filePath: string | null = null;
  private notes = new Map<string, CodeNote>();

  /** 打开/切换工作区时调用；传 null 表示关闭 */
  attach(rootPath: string | null): void {
    this.root = rootPath;
    this.notes.clear();
    this.filePath = rootPath ? path.join(rootPath, NOTES_DIR, NOTES_FILE) : null;
    if (!this.filePath) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as Partial<NotesFile>;
      for (const item of raw.notes ?? []) {
        const parsed = CodeNoteSchema.safeParse(item);
        if (parsed.success) this.notes.set(parsed.data.id, parsed.data);
      }
    } catch {
      /* 文件不存在或损坏：从空集开始，首次写入时重建 */
    }
  }

  get rootPath(): string | null {
    return this.root;
  }

  list(relPath?: string): CodeNote[] {
    const all = [...this.notes.values()];
    const filtered = relPath ? all.filter((n) => n.anchor?.path === relPath) : all;
    return filtered.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  get(id: string): CodeNote | null {
    return this.notes.get(id) ?? null;
  }

  create(input: NoteCreateInput): CodeNote {
    this.assertWorkspace();
    const anchor = input.anchor ? this.validateAnchor(input.anchor) : undefined;
    const now = Date.now();
    const note: CodeNote = {
      id: randomUUID(),
      ...(anchor ? { anchor } : {}),
      title: input.title,
      body: input.body ?? "",
      ...(input.question !== undefined ? { question: input.question } : {}),
      ...(input.answer !== undefined ? { answer: input.answer } : {}),
      tags: normalizeTags(input.tags),
      createdAt: now,
      updatedAt: now,
    };
    this.notes.set(note.id, note);
    this.persist();
    return note;
  }

  update(id: string, patch: NoteUpdateInput): CodeNote {
    this.assertWorkspace();
    const current = this.notes.get(id);
    if (!current) throw new Error(`笔记不存在: ${id}`);
    const next: CodeNote = { ...current };
    if (patch.anchor !== undefined) {
      if (patch.anchor === null) delete next.anchor;
      else next.anchor = this.validateAnchor(patch.anchor);
    }
    if (patch.title !== undefined) next.title = patch.title;
    if (patch.body !== undefined) next.body = patch.body;
    if (patch.tags !== undefined) next.tags = normalizeTags(patch.tags);
    if (patch.question !== undefined) {
      if (patch.question === null) delete next.question;
      else next.question = patch.question;
    }
    if (patch.answer !== undefined) {
      if (patch.answer === null) delete next.answer;
      else next.answer = patch.answer;
    }
    next.updatedAt = Date.now();
    this.notes.set(id, next);
    this.persist();
    return next;
  }

  remove(id: string): void {
    this.assertWorkspace();
    if (!this.notes.delete(id)) throw new Error(`笔记不存在: ${id}`);
    this.persist();
  }

  /** 与给定行范围相交的笔记（上下文注入用） */
  notesForRange(relPath: string, startLine: number, endLine: number): CodeNote[] {
    return this.list(relPath).filter((n) => {
      if (!n.anchor) return false;
      return n.anchor.startLine <= endLine && startLine <= n.anchor.endLine;
    });
  }

  private assertWorkspace(): void {
    if (!this.root || !this.filePath) throw new Error("工作区未打开，无法保存笔记");
  }

  private validateAnchor(anchor: NoteAnchor): NoteAnchor {
    this.assertWorkspace();
    if (path.isAbsolute(anchor.path)) throw new Error(`笔记锚点必须是相对路径: ${anchor.path}`);
    const abs = path.resolve(this.root!, anchor.path);
    if (abs !== this.root && !abs.startsWith(this.root + path.sep)) {
      throw new Error(`笔记锚点越界: ${anchor.path}`);
    }
    const start = Math.max(0, Math.floor(anchor.startLine));
    const end = Math.max(start, Math.floor(anchor.endLine));
    return { path: anchor.path, startLine: start, endLine: end };
  }

  private persist(): void {
    this.assertWorkspace();
    const filePath = this.filePath!;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const payload: NotesFile = { version: FILE_VERSION, notes: this.list() };
    const tmp = `${filePath}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    fs.renameSync(tmp, filePath);
  }
}

function normalizeTags(tags: string[] | undefined): string[] {
  return [...new Set((tags ?? []).map((t) => t.trim()).filter(Boolean))];
}
