/**
 * 构建后校验：preload 产物必须是主进程加载的那个 CommonJS 文件，且不依赖 zod。
 *
 * 这类错误类型检查与单测都发现不了，但会让应用启动即白屏（window.guanzhao 缺失），
 * 因此在 `pnpm build` 末尾硬失败。
 */
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const preload = path.join(root, "out/preload/index.cjs");
const main = path.join(root, "out/main/index.js");
const problems = [];

if (!fs.existsSync(preload)) {
  problems.push(`缺少 preload 产物: ${preload}（electron-vite 是否输出为 CJS index.cjs？）`);
} else {
  const bundle = fs.readFileSync(preload, "utf8");
  if (/require\(["']zod["']\)|from\s+["']zod["']/.test(bundle)) {
    problems.push("preload 产物包含 zod 依赖：sandbox preload 无法加载，请改用 @guanzhao/protocol/ipc");
  }
  if (/^\s*import\s/m.test(bundle)) {
    problems.push("preload 产物包含 ESM import：sandbox preload 必须是 CommonJS");
  }
  if (!bundle.includes('require("electron")')) {
    problems.push("preload 产物未引用 electron（可能打包异常）");
  }
}

if (!fs.existsSync(main)) {
  problems.push(`缺少主进程产物: ${main}`);
} else {
  const mainBundle = fs.readFileSync(main, "utf8");
  if (!mainBundle.includes("index.cjs")) {
    problems.push("主进程产物未引用 preload/index.cjs，可能与实际产物名不一致");
  }
  // @guanzhao/* 是 TS 源码包（含无扩展名相对导入），必须打进 bundle；
  // 残留 import 会在 Electron 里触发 ERR_MODULE_NOT_FOUND（./db 之类）。
  const leaked = [...mainBundle.matchAll(/from\s+["'](@guanzhao\/[^"']+)["']/g)].map((m) => m[1]);
  if (leaked.length > 0) {
    problems.push(
      `主进程产物残留未打包的 workspace 依赖: ${[...new Set(leaked)].join(", ")}` +
        "（检查 electron.vite.config.ts 的 bundledWorkspaceDeps）",
    );
  }
}

if (problems.length > 0) {
  console.error("✖ preload 构建校验失败：");
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log("✔ preload 构建校验通过（CJS / 无 zod / 路径一致）");
