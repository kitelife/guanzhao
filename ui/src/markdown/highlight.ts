/**
 * Chat code-block syntax highlighting.
 *
 * Monaco is already a dependency (the code view), so its Monarch grammars are reused instead
 * of shipping another highlighter. `monaco.editor.tokenize` is synchronous but the grammar of
 * a language is loaded lazily, so the first call per language must first await `colorize("")`
 * — otherwise the first render silently falls back to plain text.
 *
 * Token names are mapped to a small set of semantic classes (`hl-kw`, `hl-str`, ...) that are
 * themed in styles.css; we deliberately do not use Monaco's `mtk*` classes, since those are
 * injected globally by the editor theme and would leak the editor palette into chat.
 */
import * as monaco from "monaco-editor";

/** Fence label → Monaco language id. Anything missing falls back to an id lookup. */
const LANG_ALIASES: Record<string, string> = {
  "c++": "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hh: "cpp",
  hxx: "cpp",
  inl: "cpp",
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  py: "python",
  python3: "python",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  shell: "shell",
  console: "shell",
  yml: "yaml",
  proto: "protobuf",
  protobuf: "protobuf",
  "objective-c": "objective-c",
  objc: "objective-c",
  md: "markdown",
  docker: "dockerfile",
  vim: "plaintext",
  text: "plaintext",
  txt: "plaintext",
  plaintext: "plaintext",
};

/** Label shown in the block header; falls back to the fence label itself (upper-cased). */
const LANG_LABELS: Record<string, string> = {
  cpp: "C++",
  c: "C",
  python: "Python",
  go: "Go",
  java: "Java",
  rust: "Rust",
  kotlin: "Kotlin",
  ruby: "Ruby",
  php: "PHP",
  swift: "Swift",
  typescript: "TypeScript",
  javascript: "JavaScript",
  json: "JSON",
  yaml: "YAML",
  toml: "TOML",
  sql: "SQL",
  shell: "Shell",
  bash: "Bash",
  protobuf: "Protocol Buffers",
  markdown: "Markdown",
  dockerfile: "Dockerfile",
  html: "HTML",
  css: "CSS",
  scss: "SCSS",
  xml: "XML",
  lua: "Lua",
  perl: "Perl",
  csharp: "C#",
  objective_c: "Objective-C",
};

/** Highlighting a huge blob costs more than it is worth; show it plain instead. */
const MAX_HIGHLIGHT_CHARS = 24_000;
/** A grammar that fails to load must not keep a block waiting forever. */
const GRAMMAR_TIMEOUT_MS = 4_000;
/** Streaming rewrites the same block many times; keep a small cache of finished results. */
const CACHE_LIMIT = 80;

const cache = new Map<string, string>();
const loaded = new Map<string, Promise<void>>();
const ready = new Set<string>();
let registeredIds: Set<string> | null = null;

function registryIds(): Set<string> {
  if (!registeredIds) registeredIds = new Set(monaco.languages.getLanguages().map((l) => l.id));
  return registeredIds;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (ch) =>
    ch === "&" ? "&amp;" : ch === "<" ? "&lt;" : ch === ">" ? "&gt;" : "&quot;",
  );
}

function classNameOf(type: string): string | null {
  if (!type) return null;
  if (type.startsWith("comment")) return "hl-com";
  if (type.startsWith("string")) return "hl-str";
  if (type.startsWith("keyword.directive") || type.startsWith("keyword.preprocessor")) return "hl-meta";
  if (type.startsWith("keyword")) return "hl-kw";
  if (type.startsWith("number")) return "hl-num";
  if (type.startsWith("type")) return "hl-type";
  if (type.startsWith("annotation") || type.startsWith("decorator") || type.startsWith("meta")) {
    return "hl-meta";
  }
  if (type.startsWith("attribute.value")) return "hl-str";
  if (type.startsWith("attribute")) return "hl-attr";
  if (type.startsWith("tag")) return "hl-kw";
  if (type.startsWith("constant") || type.startsWith("predefined") || type.startsWith("regexp")) {
    return "hl-const";
  }
  if (type.startsWith("function")) return "hl-fn";
  if (type.startsWith("operator") || type.startsWith("delimiter")) return "hl-op";
  return null;
}

function lineHtml(line: string, tokens: { offset: number; type: string }[]): string {
  let html = "";
  let cursor = 0;
  for (let i = 0; i < tokens.length; i++) {
    const start = Math.min(Math.max(tokens[i].offset, 0), line.length);
    if (start > cursor) html += escapeHtml(line.slice(cursor, start));
    const end = Math.min(
      i + 1 < tokens.length ? Math.max(tokens[i + 1].offset, start) : line.length,
      line.length,
    );
    const text = line.slice(start, end);
    const cls = classNameOf(tokens[i].type);
    html += cls && text ? `<span class="${cls}">${escapeHtml(text)}</span>` : escapeHtml(text);
    cursor = end;
  }
  return html + escapeHtml(line.slice(cursor));
}

export function escapeCodeText(text: string): string {
  return escapeHtml(text);
}

/** Monaco language id for a fence label, or null when the label is not a known language. */
export function languageIdFor(fence: string | null | undefined): string | null {
  if (!fence) return null;
  const label = fence.trim().toLowerCase();
  if (!label) return null;
  const id = LANG_ALIASES[label] ?? label;
  if (id === "plaintext") return null;
  return registryIds().has(id) ? id : null;
}

/** Human-readable label for the block header. */
export function languageLabel(fence: string | null | undefined): string {
  if (!fence) return "代码";
  const label = fence.trim();
  if (!label) return "代码";
  const id = (LANG_ALIASES[label.toLowerCase()] ?? label.toLowerCase()).replace(/-/g, "_");
  return LANG_LABELS[id] ?? (label.length <= 12 ? label.toUpperCase() : label);
}

function render(code: string, languageId: string): string {
  const sources = code.split(/\r\n|\r|\n/);
  const tokenized = monaco.editor.tokenize(code, languageId);
  const lines: string[] = [];
  for (let i = 0; i < sources.length; i++) {
    const tokens = tokenized[i] ?? [];
    lines.push(lineHtml(sources[i], tokens));
  }
  return lines.join("\n");
}

/**
 * Monaco's JSON support is worker based, so `tokenize` yields no tokens for it. JSON is small
 * enough to tokenize here instead of leaving the most common config sample uncolored.
 */
const JSON_TOKEN_RE =
  /("(?:\\.|[^"\\])*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b|([{}[\],:])/g;

function renderJson(code: string): string {
  return code
    .split(/\r\n|\r|\n/)
    .map((line) => {
      let html = "";
      let cursor = 0;
      for (const match of line.matchAll(JSON_TOKEN_RE)) {
        const start = match.index ?? 0;
        if (start > cursor) html += escapeHtml(line.slice(cursor, start));
        const [whole, str, colon, num, lit, punct] = match;
        if (str) {
          html += `<span class="${colon ? "hl-attr" : "hl-str"}">${escapeHtml(str)}</span>`;
          if (colon) html += `<span class="hl-op">${escapeHtml(colon)}</span>`;
        } else if (num) {
          html += `<span class="hl-num">${escapeHtml(num)}</span>`;
        } else if (lit) {
          html += `<span class="hl-kw">${escapeHtml(lit)}</span>`;
        } else if (punct) {
          html += `<span class="hl-op">${escapeHtml(punct)}</span>`;
        }
        cursor = start + whole.length;
      }
      return html + escapeHtml(line.slice(cursor));
    })
    .join("\n");
}

/** Languages handled without Monaco (no Monarch grammar available for them). */
function isSelfRendered(languageId: string): boolean {
  return languageId === "json";
}

async function ensureLanguage(languageId: string): Promise<void> {
  if (ready.has(languageId)) return;
  let pending = loaded.get(languageId);
  if (!pending) {
    // An empty colorize call resolves only after the Monarch grammar is registered. On failure
    // or timeout the entry is dropped so a later block can retry, and the block stays plain.
    pending = new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        loaded.delete(languageId);
        finish();
      }, GRAMMAR_TIMEOUT_MS);
      void monaco.editor.colorize("", languageId, {}).then(
        () => {
          ready.add(languageId);
          finish();
        },
        () => {
          loaded.delete(languageId);
          finish();
        },
      );
    });
    loaded.set(languageId, pending);
  }
  await pending;
}

function renderCached(code: string, languageId: string): string {
  const key = `${languageId}\u0000${code}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const html = isSelfRendered(languageId) ? renderJson(code) : render(code, languageId);
  if (cache.size >= CACHE_LIMIT) cache.clear();
  cache.set(key, html);
  return html;
}

/**
 * Same as `highlightCode`, but only for languages whose grammar is already loaded. Used to
 * paint the first frame of a block synchronously (otherwise every block flashes plain text).
 */
export function highlightCodeSync(code: string, languageId: string | null): string | null {
  if (!languageId || code.length > MAX_HIGHLIGHT_CHARS) return null;
  if (!isSelfRendered(languageId) && !ready.has(languageId)) return null;
  return renderCached(code, languageId);
}

/**
 * Highlighted inner HTML for `code`, or `null` when it should stay plain (no language, unknown
 * language, or too large). Never throws: a failed grammar load degrades to plain text.
 */
export async function highlightCode(
  code: string,
  languageId: string | null,
): Promise<string | null> {
  if (!languageId || code.length > MAX_HIGHLIGHT_CHARS) return null;
  try {
    if (!isSelfRendered(languageId)) await ensureLanguage(languageId);
    return renderCached(code, languageId);
  } catch {
    return null;
  }
}
