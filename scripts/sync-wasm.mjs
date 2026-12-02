// Copy the tree-sitter runtime and grammar wasm files for registered languages into
// public/wasm, published as-is by Vite (directly fetchable in dev and in the packaged
// mygo://localhost).
import { createRequire } from "node:module";
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const root = dirname(import.meta.dirname);
const out = join(root, "public", "wasm");

const grammars = [
  "typescript", "tsx", "javascript", "python", "rust", "go", "java",
  "c", "cpp", "kotlin", "ruby", "php", "swift", "bash", "markdown", "json",
  "css", "html", "yaml",
];

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const coreWasm = require.resolve("web-tree-sitter/tree-sitter.wasm");
const firstGrammar = require.resolve("tree-sitter-wasms/out/tree-sitter-go.wasm");

cpSync(coreWasm, join(out, "tree-sitter.wasm"));
let copied = 1;
for (const grammar of grammars) {
  const src = join(dirname(firstGrammar), `tree-sitter-${grammar}.wasm`);
  if (!existsSync(src)) {
    console.warn(`skip missing grammar: ${grammar}`);
    continue;
  }
  cpSync(src, join(out, `tree-sitter-${grammar}.wasm`));
  copied++;
}
console.log(`tree-sitter wasm → public/wasm (${copied} files)`);
