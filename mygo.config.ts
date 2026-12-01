import { defineConfig } from "mygo-cli";

export default defineConfig({
  name: "观照",
  slug: "guanzhao",
  identifier: "ai.maxwell.guanzhao",
  version: "1.2.0",
  devUrl: "http://127.0.0.1:5173",
  devCommand: "bun run dev:web",
  buildCommand: "bun run build:web",
  frontendDist: "dist",
  bindings: "ui/src/mygo.ts",
  out: "build",
  // The terminal plugin loads libghostty-vt, which needs macOS 13 or later.
  macOS: { minimumSystemVersion: "13.0" },
});
