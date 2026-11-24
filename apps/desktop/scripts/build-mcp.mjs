/**
 * MCP server 打包：esbuild 独立 bundle（node 平台）。
 * @guanzhao/* TS 源码打包进产物；SDK/zod 等 node_modules 保持 external 由运行时解析。
 */
import { build } from "esbuild";

await build({
  entryPoints: ["src/mcp-server/index.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outfile: "out/mcp-server.mjs",
  external: ["@modelcontextprotocol/sdk", "zod"],
  sourcemap: false,
  logLevel: "info",
});
