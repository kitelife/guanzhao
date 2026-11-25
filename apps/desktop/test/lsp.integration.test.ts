/**
 * LSP 真实集成测试：用 npm 安装的 typescript-language-server 与 pyright 起真实进程。
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LspManager } from "../src/main/lsp/manager";

const require = createRequire(import.meta.url);

/** 取包 bin 字段指向的真实 JS 入口（pnpm .bin shim 是 shell 脚本，不能用 node 直接跑） */
function binEntry(pkg: string, binName: string): string {
  const pkgJson = require(`${pkg}/package.json`) as {
    bin: string | Record<string, string>;
    main?: string;
  };
  const rel = typeof pkgJson.bin === "string" ? pkgJson.bin : pkgJson.bin[binName];
  if (!rel) throw new Error(`包 ${pkg} 没有 bin: ${binName}`);
  return path.resolve(path.dirname(require.resolve(`${pkg}/package.json`)), rel);
}

describe("LspManager 集成（typescript-language-server）", () => {
  let root: string;
  let manager: LspManager;
  const foo = [
    "export function greet(name: string): string {",
    "  return `hello ${name}`;",
    "}",
  ].join("\n");
  const bar = ["import { greet } from './foo';", "export const msg = greet('world');", ""].join("\n");

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "gz-lsp-"));
    fs.writeFileSync(path.join(root, "foo.ts"), foo);
    fs.writeFileSync(path.join(root, "bar.ts"), bar);
    manager = new LspManager({
      rootPath: root,
      commandOverrides: {
        typescript: {
          command: process.execPath,
          args: [
            binEntry("typescript-language-server", "typescript-language-server"),
            "--stdio",
          ],
        },
      },
    });
  }, 60_000);

  afterAll(async () => {
    await manager?.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("hover 返回类型信息", async () => {
    const hover = await manager.hover("bar.ts", bar, { line: 1, column: 20 });
    expect(hover).not.toBeNull();
    expect(hover!.contents.toLowerCase()).toContain("greet");
  }, 30_000);

  it("definition 从调用处跳到声明", async () => {
    const defs = await manager.definition("bar.ts", bar, { line: 1, column: 20 });
    expect(defs.length).toBeGreaterThan(0);
    expect(defs[0].path).toBe("foo.ts");
    expect(defs[0].range.start.line).toBe(0);
  }, 30_000);

  it("references 找到跨文件引用", async () => {
    const refs = await manager.references("foo.ts", foo, { line: 0, column: 16 });
    const paths = refs.map((r) => r.path);
    expect(paths).toContain("bar.ts");
  }, 30_000);

  it("诊断：类型错误被 publishDiagnostics 推送", async () => {
    const bad = ["export const n: number = 'not a number';", ""].join("\n");
    fs.writeFileSync(path.join(root, "bad.ts"), bad);
    // didOpen 触发诊断
    await manager.hover("bad.ts", bad, { line: 0, column: 10 });
    // tsserver 异步推送，轮询等待
    let diags: ReturnType<typeof manager.getDiagnostics> = [];
    for (let i = 0; i < 30; i++) {
      diags = manager.getDiagnostics("bad.ts");
      if (diags.length > 0) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    expect(diags.length).toBeGreaterThan(0);
    expect(diags[0].severity).toBe(1);
    expect(diags[0].path).toBe("bad.ts");
  }, 30_000);
});

describe("LspManager 集成（pyright）", () => {
  let root: string;
  let manager: LspManager;
  const mod = ["def greet(name: str) -> str:", "    return f'hello {name}'", ""].join("\n");
  const main = ["from mod import greet", "x = greet('world')", ""].join("\n");

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "gz-py-"));
    fs.writeFileSync(path.join(root, "mod.py"), mod);
    fs.writeFileSync(path.join(root, "main.py"), main);
    manager = new LspManager({
      rootPath: root,
      commandOverrides: {
        python: {
          command: process.execPath,
          args: [binEntry("pyright", "pyright-langserver"), "--stdio"],
        },
      },
    });
  }, 60_000);

  afterAll(async () => {
    await manager?.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("python definition 跳转", async () => {
    const defs = await manager.definition("main.py", main, { line: 1, column: 6 });
    expect(defs.length).toBeGreaterThan(0);
    expect(defs[0].path).toBe("mod.py");
  }, 60_000);
});

describe("降级行为", () => {
  it("未知语言返回 null/[] 而不是抛错", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "gz-no-lang-"));
    fs.writeFileSync(path.join(root, "a.unknownext"), "hello");
    const manager = new LspManager({ rootPath: root });
    expect(await manager.ensureServer("a.unknownext")).toBeNull();
    expect(await manager.hover("a.unknownext", "hello", { line: 0, column: 0 })).toBeNull();
    expect(await manager.definition("a.unknownext", "hello", { line: 0, column: 0 })).toEqual([]);
    await manager.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  });
});
