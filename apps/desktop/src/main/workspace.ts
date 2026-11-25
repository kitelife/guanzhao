/**
 * WorkspaceService —— 项目生命周期、文件树、忽略规则（设计文档 5.1）。
 */
import { dialog } from "electron";
import fs from "node:fs/promises";
import path from "node:path";
import ignore, { type Ignore } from "ignore";
import { languageByPath, languageIdByPath } from "@guanzhao/lang-registry";
import type { FileNode, TextDocument } from "@guanzhao/protocol";

/** 超过该大小不进索引，仅可分块查看 */
const MAX_READ_SIZE = 2 * 1024 * 1024;

/** 内置忽略（无论 .gitignore 如何都生效） */
const BUILTIN_IGNORES = [
  "node_modules/",
  ".git/",
  "dist/",
  "out/",
  "release/",
  "build/",
  "target/",
  ".guanzhao/",
  "__pycache__/",
  ".venv/",
  "*.min.js",
  "*.map",
];

export class WorkspaceService {
  rootPath: string | null = null;
  private ig: Ignore = ignore();

  /** dir 为空时弹系统选择框 */
  async open(dir?: string): Promise<{ rootPath: string; name: string }> {
    let target = dir;
    if (!target) {
      const picked = await dialog.showOpenDialog({
        properties: ["openDirectory"],
        title: "打开项目目录",
      });
      if (picked.canceled || picked.filePaths.length === 0) {
        throw new Error("cancelled");
      }
      target = picked.filePaths[0];
    }
    const stat = await fs.stat(target);
    if (!stat.isDirectory()) throw new Error(`不是目录: ${target}`);
    this.rootPath = target;
    await this.reloadIgnores();
    return { rootPath: target, name: path.basename(target) };
  }

  private async reloadIgnores(): Promise<void> {
    this.ig = ignore().add(BUILTIN_IGNORES);
    if (!this.rootPath) return;
    try {
      const gitignore = await fs.readFile(path.join(this.rootPath, ".gitignore"), "utf8");
      this.ig.add(gitignore);
    } catch {
      /* 无 .gitignore */
    }
  }

  private resolve(relPath: string): string {
    if (!this.rootPath) throw new Error("工作区未打开");
    const abs = path.resolve(this.rootPath, relPath);
    // 防目录穿越
    if (abs !== this.rootPath && !abs.startsWith(this.rootPath + path.sep)) {
      throw new Error(`路径越界: ${relPath}`);
    }
    return abs;
  }

  /** 惰性列目录（depth 仅当前层级；递归由渲染端按需展开） */
  async getTree(relPath: string, depth = 1): Promise<FileNode[]> {
    const abs = this.resolve(relPath || ".");
    const dirents = await fs.readdir(abs, { withFileTypes: true });
    const nodes: FileNode[] = [];
    for (const d of dirents) {
      const childRel = relPath ? `${relPath}/${d.name}` : d.name;
      if (this.ig.ignores(childRel + (d.isDirectory() ? "/" : ""))) continue;
      if (d.name === ".gitignore" || d.name === ".git") continue;
      const node: FileNode = {
        name: d.name,
        path: childRel,
        kind: d.isDirectory() ? "directory" : "file",
        language: d.isDirectory() ? undefined : languageIdByPath(d.name),
      };
      nodes.push(node);
    }
    nodes.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "directory" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    void depth; // 递归加载由渲染端驱动
    return nodes;
  }

  async readFile(relPath: string): Promise<TextDocument> {
    const abs = this.resolve(relPath);
    const stat = await fs.stat(abs);
    let truncated = false;
    let text: string;
    if (stat.size > MAX_READ_SIZE) {
      const fh = await fs.open(abs, "r");
      try {
        const buf = Buffer.alloc(MAX_READ_SIZE);
        await fh.read(buf, 0, MAX_READ_SIZE, 0);
        text = buf.toString("utf8");
      } finally {
        await fh.close();
      }
      truncated = true;
    } else {
      text = await fs.readFile(abs, "utf8");
    }
    return { path: relPath, text, language: languageIdByPath(relPath), truncated };
  }

  /** 文件 mtime 作为解析缓存版本号 */
  async fileVersion(relPath: string): Promise<number> {
    const stat = await fs.stat(this.resolve(relPath));
    return stat.mtimeMs;
  }

  /** 遍历已注册语言的源码文件（忽略规则生效），供索引构建 */
  async listSourceFiles(cap = 5000): Promise<Array<{ path: string; mtime: number; size: number }>> {
    if (!this.rootPath) throw new Error("工作区未打开");
    const out: Array<{ path: string; mtime: number; size: number }> = [];
    const walk = async (relPath: string): Promise<void> => {
      if (out.length >= cap) return;
      const entries = await fs.readdir(path.join(this.rootPath!, relPath || "."), {
        withFileTypes: true,
      });
      for (const d of entries) {
        if (out.length >= cap) return;
        const childRel = relPath ? `${relPath}/${d.name}` : d.name;
        if (this.ig.ignores(childRel + (d.isDirectory() ? "/" : ""))) continue;
        if (d.isDirectory()) {
          await walk(childRel);
        } else if (languageByPath(d.name)) {
          const st = await fs.stat(path.join(this.rootPath!, childRel));
          out.push({ path: childRel, mtime: st.mtimeMs, size: st.size });
        }
      }
    };
    await walk("");
    return out;
  }
}
