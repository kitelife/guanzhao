import { defineConfig } from "mygo-cli";

export default defineConfig({
  name: "观照",
  slug: "guanzhao",
  identifier: "dev.guanzhao.app",
  version: "0.1.0",
  devUrl: "http://127.0.0.1:5173",
  devCommand: "bun run dev:web",
  buildCommand: "bun run build:web",
  frontendDist: "dist",
  bindings: "src/renderer/src/mygo.ts",
  out: "build",
});
