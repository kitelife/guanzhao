/**
 * 启动契约：preload 的产物名 / 模块格式必须与主进程加载路径一致。
 *
 * 背景：`sandbox: true` 的 preload 只能是 CommonJS 且不能加载 zod 等 node_modules，
 * 之前产物是 index.mjs、主进程却加载 index.js，导致 window.guanzhao 从未注入、
 * 应用启动即白屏，而类型检查与纯逻辑单测都发现不了。
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PRELOAD_RELATIVE, resolvePreloadPath } from "../src/main/app-paths";

const appRoot = path.resolve(import.meta.dirname, "..");

describe("preload 启动契约", () => {
  it("主进程加载路径与构建产物名一致（.cjs）", () => {
    expect(PRELOAD_RELATIVE).toBe("../preload/index.cjs");
    expect(resolvePreloadPath(path.join("/tmp", "out", "main"))).toBe(
      path.join("/tmp", "out", "preload", "index.cjs"),
    );
  });

  it("electron-vite 将 preload 输出为 CommonJS index.cjs", () => {
    const config = fs.readFileSync(path.join(appRoot, "electron.vite.config.ts"), "utf8");
    expect(config).toContain('format: "cjs"');
    expect(config).toContain('entryFileNames: "[name].cjs"');
  });

  it("preload 源码不引入含 zod 的协议主入口", () => {
    const src = fs.readFileSync(path.join(appRoot, "src/preload/index.ts"), "utf8");
    expect(src).toMatch(/from\s+"@guanzhao\/protocol\/ipc"/);
    // 只允许 `import type ... from "@guanzhao/protocol"`（构建期擦除）
    expect(src).not.toMatch(/^import\s+\{(?![^}]*\btype\b)[^}]*\}\s*from\s+"@guanzhao\/protocol";/m);
    expect(src).not.toMatch(/from\s+"zod"/);
  });

  const preloadOut = path.join(appRoot, "out/preload/index.cjs");
  it.skipIf(!fs.existsSync(preloadOut))("构建产物为 CJS 且不依赖 zod", () => {
    const bundle = fs.readFileSync(preloadOut, "utf8");
    expect(bundle).toContain('require("electron")');
    expect(bundle).not.toMatch(/require\("zod"\)/);
    expect(bundle).not.toMatch(/^import\s/m);
  });

  const mainOut = path.join(appRoot, "out/main/index.js");
  it.skipIf(!fs.existsSync(mainOut))("主进程产物引用的 preload 文件真实存在", () => {
    const bundle = fs.readFileSync(mainOut, "utf8");
    expect(bundle).toContain("index.cjs");
    expect(fs.existsSync(path.join(appRoot, "out/preload/index.cjs"))).toBe(true);
  });
});
