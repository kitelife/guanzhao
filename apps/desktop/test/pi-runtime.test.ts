/**
 * pi 子进程运行时：CLI 绝对路径 + Electron 作为 node 的 shim。
 * 打包后 CLI 在 app.asar 内，必须由 Electron 执行，因此 shim 是硬要求。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ensureNodeShim, resolvePiCliPath, resolvePiRuntime } from "../src/main/pi-runtime";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gz-pi-runtime-"));

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("pi-runtime", () => {
  it("CLI 解析为绝对路径且存在（bundle/cli.js）", () => {
    const cli = resolvePiCliPath();
    expect(path.isAbsolute(cli)).toBe(true);
    expect(cli.endsWith("dist/bundle/cli.js")).toBe(true);
    expect(fs.existsSync(cli)).toBe(true);
  });

  it("node shim 指向当前 Electron/Node 可执行文件并前置到 PATH", () => {
    const env = ensureNodeShim(tmp);
    expect(env.ELECTRON_RUN_AS_NODE).toBe("1");
    const shimDir = path.join(tmp, "node-shim");
    const name = process.platform === "win32" ? "node.exe" : "node";
    const shim = path.join(shimDir, name);
    expect(fs.existsSync(shim)).toBe(true);
    expect(env.PATH?.startsWith(shimDir)).toBe(true);
    if (process.platform !== "win32") {
      expect(fs.readlinkSync(shim)).toBe(process.execPath);
    }
  });

  it("重复调用幂等（仍指向当前可执行文件）", () => {
    ensureNodeShim(tmp);
    const env = ensureNodeShim(tmp);
    const shim = path.join(tmp, "node-shim", process.platform === "win32" ? "node.exe" : "node");
    expect(fs.existsSync(shim)).toBe(true);
    expect(env.PATH).toContain(path.join(tmp, "node-shim"));
    const runtime = resolvePiRuntime(tmp);
    expect(runtime.cliPath.endsWith("cli.js")).toBe(true);
  });
});
