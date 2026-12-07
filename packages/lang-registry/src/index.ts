/**
 * Language registry: adding a language = adding one data entry, with zero changes to core code
 * (design doc appendix A).
 * treesitterGrammar is the wasm name in tree-sitter-wasms; lsp is reserved for M2 integration.
 */

export interface LspConfig {
  /** Server startup command (resolved from PATH or an absolute path) */
  command: string;
  args: string[];
  /** Custom command override key (used by the settings page) */
  overrideKey: string;
}

export interface LanguageEntry {
  id: string;
  displayName: string;
  extensions: string[];
  /** web-tree-sitter grammar name (inside the tree-sitter-wasms package) */
  treesitterGrammar: string;
  /** Corresponding monaco language id */
  monacoId: string;
  lsp?: LspConfig;
  /** Whether ask-scope extraction is available (class/function granularity) */
  symbolScopes: boolean;
}

export const LANGUAGES: LanguageEntry[] = [
  {
    id: "typescript",
    displayName: "TypeScript",
    extensions: [".ts", ".tsx", ".mts", ".cts"],
    treesitterGrammar: "typescript",
    monacoId: "typescript",
    lsp: {
      command: "typescript-language-server",
      args: ["--stdio"],
      overrideKey: "lsp.typescript.command",
    },
    symbolScopes: true,
  },
  {
    id: "javascript",
    displayName: "JavaScript",
    extensions: [".js", ".jsx", ".mjs", ".cjs"],
    treesitterGrammar: "javascript",
    monacoId: "javascript",
    lsp: {
      command: "typescript-language-server",
      args: ["--stdio"],
      overrideKey: "lsp.javascript.command",
    },
    symbolScopes: true,
  },
  {
    id: "python",
    displayName: "Python",
    extensions: [".py", ".pyi"],
    treesitterGrammar: "python",
    monacoId: "python",
    // The main process prefers ty and falls back to pyright-langserver when it is not on PATH.
    lsp: { command: "ty", args: ["server"], overrideKey: "lsp.python.command" },
    symbolScopes: true,
  },
  {
    id: "rust",
    displayName: "Rust",
    extensions: [".rs"],
    treesitterGrammar: "rust",
    monacoId: "rust",
    lsp: { command: "rust-analyzer", args: [], overrideKey: "lsp.rust.command" },
    symbolScopes: true,
  },
  {
    id: "go",
    displayName: "Go",
    extensions: [".go"],
    treesitterGrammar: "go",
    monacoId: "go",
    lsp: { command: "gopls", args: [], overrideKey: "lsp.go.command" },
    symbolScopes: true,
  },
  {
    id: "java",
    displayName: "Java",
    extensions: [".java"],
    treesitterGrammar: "java",
    monacoId: "java",
    lsp: { command: "jdtls", args: [], overrideKey: "lsp.java.command" },
    symbolScopes: true,
  },
  {
    id: "c",
    displayName: "C",
    extensions: [".c", ".h"],
    treesitterGrammar: "c",
    monacoId: "c",
    // The main process prefers clice and falls back to clangd when it is not on PATH.
    lsp: { command: "clice", args: ["serve"], overrideKey: "lsp.c.command" },
    symbolScopes: true,
  },
  {
    id: "cpp",
    displayName: "C++",
    extensions: [".cc", ".cpp", ".cxx", ".hpp", ".hh"],
    treesitterGrammar: "cpp",
    monacoId: "cpp",
    // The main process prefers clice and falls back to clangd when it is not on PATH.
    lsp: { command: "clice", args: ["serve"], overrideKey: "lsp.cpp.command" },
    symbolScopes: true,
  },
  {
    id: "kotlin",
    displayName: "Kotlin",
    extensions: [".kt", ".kts"],
    treesitterGrammar: "kotlin",
    monacoId: "kotlin",
    lsp: {
      command: "kotlin-language-server",
      args: [],
      overrideKey: "lsp.kotlin.command",
    },
    symbolScopes: true,
  },
  {
    id: "ruby",
    displayName: "Ruby",
    extensions: [".rb", ".rake"],
    treesitterGrammar: "ruby",
    monacoId: "ruby",
    symbolScopes: true,
  },
  {
    id: "php",
    displayName: "PHP",
    extensions: [".php"],
    treesitterGrammar: "php",
    monacoId: "php",
    lsp: { command: "intelephense", args: ["--stdio"], overrideKey: "lsp.php.command" },
    symbolScopes: true,
  },
  {
    id: "swift",
    displayName: "Swift",
    extensions: [".swift"],
    treesitterGrammar: "swift",
    monacoId: "swift",
    lsp: { command: "sourcekit-lsp", args: [], overrideKey: "lsp.swift.command" },
    symbolScopes: true,
  },
  {
    id: "protobuf",
    displayName: "Protobuf",
    extensions: [".proto"],
    // No protobuf grammar in tree-sitter-wasms; outline falls back to no structure.
    treesitterGrammar: "",
    // Monaco registers this language under the id "proto" (aliases: protobuf).
    monacoId: "proto",
    lsp: { command: "buf", args: ["lsp", "serve"], overrideKey: "lsp.protobuf.command" },
    symbolScopes: false,
  },
  {
    id: "shell",
    displayName: "Shell",
    extensions: [".sh", ".bash", ".zsh"],
    treesitterGrammar: "bash",
    monacoId: "shell",
    symbolScopes: true,
  },
  {
    id: "markdown",
    displayName: "Markdown",
    extensions: [".md", ".markdown"],
    treesitterGrammar: "markdown",
    monacoId: "markdown",
    symbolScopes: false,
  },
  {
    id: "json",
    displayName: "JSON",
    extensions: [".json"],
    treesitterGrammar: "json",
    monacoId: "json",
    symbolScopes: false,
  },
  {
    id: "css",
    displayName: "CSS",
    extensions: [".css"],
    treesitterGrammar: "css",
    monacoId: "css",
    symbolScopes: false,
  },
  {
    id: "scss",
    displayName: "SCSS",
    extensions: [".scss", ".sass"],
    // No scss grammar in tree-sitter-wasms; the css grammar is used as a best-effort stand-in.
    treesitterGrammar: "css",
    monacoId: "scss",
    symbolScopes: false,
  },
  {
    id: "less",
    displayName: "Less",
    extensions: [".less"],
    treesitterGrammar: "css",
    monacoId: "less",
    symbolScopes: false,
  },
  {
    id: "html",
    displayName: "HTML",
    extensions: [".html", ".htm"],
    treesitterGrammar: "html",
    monacoId: "html",
    symbolScopes: false,
  },
  {
    id: "yaml",
    displayName: "YAML",
    extensions: [".yaml", ".yml"],
    treesitterGrammar: "yaml",
    monacoId: "yaml",
    symbolScopes: false,
  },
];

const byExtension = new Map<string, LanguageEntry>();
for (const entry of LANGUAGES) {
  for (const ext of entry.extensions) byExtension.set(ext, entry);
}

export function languageByPath(path: string): LanguageEntry | undefined {
  const dot = path.lastIndexOf(".");
  if (dot < 0) return undefined;
  return byExtension.get(path.slice(dot).toLowerCase());
}

export function languageIdByPath(path: string): string {
  return languageByPath(path)?.id ?? "plaintext";
}
