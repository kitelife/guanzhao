import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import react from "@vitejs/plugin-react";

/**
 * @guanzhao/* 为 TS 源码包，必须打进 bundle（不 externalize）；
 * 其余 node_modules 依赖保持 external 由 Node 加载。
 */
const bundledWorkspaceDeps = [
  "@guanzhao/protocol",
  "@guanzhao/protocol/ipc",
  "@guanzhao/shared",
  "@guanzhao/lang-registry",
  "@guanzhao/treesitter",
  "@guanzhao/indexer",
  "@guanzhao/indexer/db",
  "@guanzhao/indexer/queries",
];

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin({ exclude: bundledWorkspaceDeps })],
  },
  preload: {
    plugins: [externalizeDepsPlugin({ exclude: bundledWorkspaceDeps })],
    build: {
      // sandbox: true 的 preload 必须是 CommonJS（Electron 不支持 ESM preload 与 sandbox 并存），
      // 且只能依赖 electron 内置模块。产物固定为 index.cjs，主进程按此路径加载。
      rollupOptions: {
        output: {
          format: "cjs",
          entryFileNames: "[name].cjs",
        },
      },
    },
  },
  renderer: {
    plugins: [react()],
  },
});
