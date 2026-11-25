/**
 * 确保 Electron 二进制已安装（dev / 首次启动前置）。
 *
 * Electron 45 起不再有 postinstall（pnpm 也不会自动执行依赖的安装脚本），
 * 二进制缺失时 electron-vite 只会抛一句 "Electron uninstall"。这里提前检查并
 * 调用 electron 自带的 install.js 下载当前平台产物，给出明确日志。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);

let electronDir;
try {
  electronDir = path.dirname(require.resolve("electron/package.json"));
} catch {
  electronDir = path.dirname(require.resolve("electron"));
}

const pathFile = path.join(electronDir, "path.txt");
const relativeBinary = fs.existsSync(pathFile) ? fs.readFileSync(pathFile, "utf8").trim() : "";
const installed = relativeBinary
  ? fs.existsSync(path.join(electronDir, "dist", relativeBinary))
  : false;

if (installed) {
  process.exit(0);
}

console.log("[guanzhao] 未检测到 Electron 二进制，开始下载（约 100MB，仅首次）…");
try {
  execFileSync(process.execPath, [path.join(electronDir, "install.js")], { stdio: "inherit" });
} catch (err) {
  console.error(
    [
      "",
      "✖ Electron 二进制下载失败。",
      "  1) 检查网络/代理：Electron 需要访问 github.com 或其镜像；",
      "  2) 国内网络可指定镜像后重试：",
      "     ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ pnpm dev",
      "  3) 或手动安装：node apps/desktop/node_modules/electron/install.js",
      `  原因：${err && err.message ? err.message : String(err)}`,
    ].join("\n"),
  );
  process.exit(1);
}
