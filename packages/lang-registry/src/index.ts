/**
 * 语言注册表：新增语言 = 加一条数据，核心代码零改动（设计文档附录 A）。
 * treesitterGrammar 对应 tree-sitter-wasms 中的 wasm 名；lsp 为 M2 接入预留。
 */

export interface LspConfig {
  /** server 启动命令（PATH 中解析或绝对路径） */
  command: string;
  args: string[];
  /** 自定义命令覆盖键（设置页用） */
  overrideKey: string;
}

export interface LanguageEntry {
  id: string;
  displayName: string;
  extensions: string[];
  /** web-tree-sitter 的 grammar 名（tree-sitter-wasms 包内） */
  treesitterGrammar: string;
  /** 对应 monaco 语言 id */
  monacoId: string;
  lsp?: LspConfig;
  /** 提问作用域提取是否可用（class/function 粒度） */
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
    lsp: {
      command: "pyright-langserver",
      args: ["--stdio"],
      overrideKey: "lsp.python.command",
    },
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
    lsp: { command: "clangd", args: [], overrideKey: "lsp.c.command" },
    symbolScopes: true,
  },
  {
    id: "cpp",
    displayName: "C++",
    extensions: [".cc", ".cpp", ".cxx", ".hpp", ".hh"],
    treesitterGrammar: "cpp",
    monacoId: "cpp",
    lsp: { command: "clangd", args: [], overrideKey: "lsp.cpp.command" },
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
    lsp: { command: "ruby-lsp", args: [], overrideKey: "lsp.ruby.command" },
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
