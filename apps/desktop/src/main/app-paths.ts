/**
 * 打包/开发共用的资源路径常量。
 *
 * preload 的产物名与构建格式强相关：electron.vite.config.ts 将 preload 固定输出为
 * CommonJS `out/preload/index.cjs`（sandbox preload 不支持 ESM）。
 * 该常量与构建配置必须保持一致，并由测试 `preload-contract.test.ts` 校验。
 */
import path from "node:path";

export const PRELOAD_RELATIVE = "../preload/index.cjs";
export const MCP_SERVER_RELATIVE = "../mcp-server.mjs";

/** 由 out/main/index.js 所在目录解析 preload 绝对路径 */
export function resolvePreloadPath(mainDir: string): string {
  return path.join(mainDir, PRELOAD_RELATIVE);
}

export function resolveMcpServerPath(mainDir: string): string {
  return path.join(mainDir, MCP_SERVER_RELATIVE);
}
