/**
 * 打包产物校验：确认 app.asar 里运行时真正需要的东西都在。
 *
 * 这些文件缺失时类型检查、单测、electron-vite build 都不会报错，只有用户装完打开才炸，
 * 所以在 `pnpm dist` / `dist:platform` 末尾硬校验：
 * - 主进程 / preload / renderer / MCP server 产物；
 * - 主进程 externalize 的 node_modules（web-tree-sitter、pi CLI、vscode-jsonrpc 等）；
 * - tree-sitter 的 wasm 语法文件、pi 的 CLI 入口；
 * - 不应进入产物的开发依赖（vitest / electron-builder）。
 *
 * 用法：node scripts/verify-package.mjs [app 路径]
 */
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const arg = process.argv[2];

function findAsar() {
  if (arg) {
    const candidate = arg.endsWith(".asar")
      ? arg
      : path.join(arg, "Contents/Resources/app.asar");
    if (fs.existsSync(candidate)) return candidate;
    throw new Error(`未找到 ${candidate}`);
  }
  const release = path.join(root, "release");
  if (fs.existsSync(release)) {
    for (const dir of fs.readdirSync(release)) {
      for (const appName of ["观照.app", "guanzhao.app"]) {
        const candidate = path.join(release, dir, appName, "Contents/Resources/app.asar");
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }
  throw new Error("未找到打包产物，请先运行 `pnpm --filter @guanzhao/desktop dist`");
}

/** 解析 asar 头部（避免依赖 @electron/asar） */
function listAsar(file) {
  const fd = fs.openSync(file, "r");
  try {
    // 头部布局：uint32(4) | uint32(headerPickleSize) | uint32(payloadSize) | uint32(jsonLen) | json
    const header = Buffer.alloc(16);
    fs.readSync(fd, header, 0, 16, 0);
    const jsonSize = header.readUInt32LE(12);
    const jsonBuf = Buffer.alloc(jsonSize);
    fs.readSync(fd, jsonBuf, 0, jsonSize, 16);
    const tree = JSON.parse(jsonBuf.toString("utf8"));
    const out = [];
    const walk = (node, prefix) => {
      for (const [name, entry] of Object.entries(node.files ?? {})) {
        const p = `${prefix}/${name}`;
        if (entry.files) walk(entry, p);
        else out.push(p);
      }
    };
    walk(tree, "");
    return out;
  } finally {
    fs.closeSync(fd);
  }
}

const asarPath = findAsar();
const files = listAsar(asarPath);
const has = (p) => files.includes(p);
const hasPrefix = (p) => files.some((f) => f === p || f.startsWith(`${p}/`));

const required = [
  "/out/main/index.js",
  "/out/preload/index.cjs",
  "/out/renderer/index.html",
  "/out/mcp-server.mjs",
  "/node_modules/web-tree-sitter",
  "/node_modules/tree-sitter-wasms/out",
  "/node_modules/vscode-jsonrpc",
  "/node_modules/vscode-languageserver-protocol",
  "/node_modules/ignore",
  "/node_modules/zod/package.json",
  "/node_modules/@modelcontextprotocol/sdk",
  "/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js",
];
const forbidden = ["/node_modules/vitest", "/node_modules/electron-builder", "/node_modules/typescript/package.json"];

const problems = [];
for (const p of required) {
  if (!hasPrefix(p)) problems.push(`缺少 ${p}`);
}
if (!files.some((f) => f.startsWith("/node_modules/tree-sitter-wasms/out/") && f.endsWith(".wasm"))) {
  problems.push("tree-sitter-wasms 没有任何 .wasm 语法文件");
}
for (const p of forbidden) {
  if (hasPrefix(p)) problems.push(`不应包含开发依赖 ${p}`);
}

const sizeMB = (fs.statSync(asarPath).size / 1048576).toFixed(1);
if (problems.length > 0) {
  console.error(`✖ 打包校验失败（${asarPath}，${sizeMB}MB）：`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`✔ 打包校验通过（app.asar ${sizeMB}MB，${files.length} 个文件，必需依赖/资源齐全）`);
