/**
 * pi 子进程运行时环境解析。
 *
 * RpcClient 内部固定以 `spawn("node", [cli.js, ...])` 启动 pi（见 pi 1.6.0 源码），
 * 因此必须保证：
 * 1. `node` 可解析 —— **始终优先用 Electron 二进制**（`ELECTRON_RUN_AS_NODE=1` 时等价于
 *    内嵌 Node 22），而不是 PATH 上的 node。原因有两点：
 *    - 打包后 pi CLI 位于 `app.asar` 内，只有 Electron 的 asar 补丁能读，真实 node 读不了；
 *    - 用户机器的 Node 版本不确定（pi 要求 ≥22），Electron 内嵌版本与本应用一致。
 *    通过 userData 下的 PATH 前缀 shim 实现；
 * 2. cli.js 用**绝对路径** —— RpcClient 默认 `dist/cli.js` 相对 cwd 解析，
 *    而我们的 cwd 是项目根，相对路径必然失效。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface PiRuntime {
  /** 需要合并进 pi 子进程的 env（PATH shim / ELECTRON_RUN_AS_NODE） */
  env: Record<string, string>;
  /** pi CLI 绝对路径 */
  cliPath: string;
}

/**
 * 在 userData 下创建指向 Electron 二进制的 `node` shim 并前置到 PATH。
 * POSIX 用符号链接；Windows 用硬链接（失败退回复制），因为 Node 在 Windows 上
 * 不能直接 spawn 一个 .cmd（CVE-2024-27980 之后的限制）。
 */
export function ensureNodeShim(userDataDir: string): Record<string, string> {
  const dir = path.join(userDataDir, "node-shim");
  fs.mkdirSync(dir, { recursive: true });
  const name = process.platform === "win32" ? "node.exe" : "node";
  const target = path.join(dir, name);
  if (process.platform === "win32") {
    // 硬链接/复制成本低且必须指向当前 Electron；已存在则复用
    if (!fs.existsSync(target)) {
      try {
        fs.linkSync(process.execPath, target);
      } catch {
        fs.copyFileSync(process.execPath, target);
      }
    }
  } else {
    // 符号链接每次启动重建，保证应用升级/移动后仍指向正确的 Electron 二进制
    fs.rmSync(target, { force: true });
    // 符号链接本身的权限无意义，指向的 Electron 二进制自带可执行位；
    // 不要对链接做 chmod（macOS 上会 EPERM，部分受限环境也不允许）
    fs.symlinkSync(process.execPath, target);
  }
  return {
    ELECTRON_RUN_AS_NODE: "1",
    PATH: `${dir}${path.delimiter}${process.env.PATH ?? ""}`,
  };
}

/** 解析 pi CLI 的绝对路径（bundle/cli.js 为包 bin 入口，独立于 cwd） */
export function resolvePiCliPath(): string {
  const candidates: string[] = [];
  // 首选包解析（dev / asar 内均可），失败时退回 node_modules 相对路径
  try {
    const entry = fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"));
    const distDir = path.dirname(entry);
    candidates.push(path.join(distDir, "bundle", "cli.js"), path.join(distDir, "cli.js"));
  } catch {
    /* 打包/测试环境下 resolve 可能不可用，走下面的兜底 */
  }
  candidates.push(
    path.join(
      import.meta.dirname,
      "../../node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js",
    ),
  );
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error(`未找到 pi CLI 入口（已尝试 ${candidates.join(", ")}）`);
}

export function resolvePiRuntime(userDataDir: string): PiRuntime {
  return { env: ensureNodeShim(userDataDir), cliPath: resolvePiCliPath() };
}
