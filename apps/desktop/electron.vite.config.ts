import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import react from "@vitejs/plugin-react";

/**
 * @guanzhao/* 为 TS 源码包，必须打进 bundle（不 externalize）；
 * 其余 node_modules 依赖保持 external 由 Node 加载。
 */
const bundledWorkspaceDeps = [
  "@guanzhao/protocol",
  "@guanzhao/shared",
  "@guanzhao/lang-registry",
  "@guanzhao/treesitter",
];

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin({ exclude: bundledWorkspaceDeps })],
  },
  preload: {
    plugins: [externalizeDepsPlugin({ exclude: bundledWorkspaceDeps })],
  },
  renderer: {
    plugins: [react()],
  },
});
