/**
 * Markdown rendering for chat answers: code reference jumps, math, Mermaid/SVG.
 *
 * Two things to watch out for:
 * 1. Reference replacement must only happen in body text outside code fences — otherwise
 *    `[a.ts:1-2]` inside code blocks gets rewritten and renders as visible `[...](ref:...)`
 *    garbage text;
 * 2. `urlTransform` must not allow arbitrary URLs, otherwise a `javascript:` link emitted by
 *    the model would execute script in the renderer when clicked (the renderer holds the full
 *    IPC allowlist).
 */
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { MarkdownCode, MarkdownPre } from "./embeds";
import { protectMath, remarkMath } from "./math-plugin";
import { protectCjkStrong, remarkStripCjkMarkers } from "./emphasis-plugin";
import { remarkSvg } from "./svg-plugin";
import { useApp } from "../stores/app";

const REF_SPEC = "[\\w./\\\\-]+:\\d+(?:-\\d+)?";
const REF_SPEC_RE = new RegExp(`^${REF_SPEC}$`);
/**
 * One pass over each line, matching in priority order:
 * 1. inline code — leave untouched;
 * 2. Markdown links — a link whose label/href is a code reference becomes a `ref:` link;
 * 3. bare `[path:1-2]` references.
 *
 * The model often writes `[src/x.hpp:1-2](src/x.hpp:1-2)`. Linkifying the label separately
 * would append the href a second time as literal text, which is the duplication users see.
 */
const TOKEN_PATTERN = new RegExp(
  "(`[^`]*`)" +
    `|\\[([^\\]]*)\\]\\(([^()\\s]*)\\)` +
    `|\\[(${REF_SPEC})\\]`,
  "g",
);
const SAFE_URL = /^(ref:|https?:|mailto:|#)/i;

function linkifyRefs(markdown: string): string {
  let inFence = false;
  return markdown
    .split("\n")
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) {
        inFence = !inFence;
        return line;
      }
      if (inFence) return line;
      return line.replace(TOKEN_PATTERN, (match, code, label, href, bare) => {
        if (code) return code;
        if (href !== undefined) {
          const spec = href.startsWith("ref:") ? href.slice(4) : href;
          if (!REF_SPEC_RE.test(spec)) return match;
          return `[${(label ?? "").trim() || spec}](ref:${spec})`;
        }
        return `[${bare}](ref:${bare})`;
      });
    })
    .join("\n");
}

export function renderWithRefs(content: string) {
  const { markdown, math } = protectMath(content);
  const prepared = protectCjkStrong(markdown);
  return (
    <Markdown
      remarkPlugins={[remarkGfm, [remarkMath, math], remarkSvg, remarkStripCjkMarkers]}
      urlTransform={(url) => (SAFE_URL.test(url) ? url : "")}
      components={{
        code: MarkdownCode,
        pre: MarkdownPre,
        a: ({ children, href }) => {
          if (href?.startsWith("ref:")) {
            const spec = href.slice(4);
            const m = spec.match(/^(.+):(\d+)(?:-(\d+))?$/);
            const jump = () => {
              if (m) {
                const start = Number(m[2]) - 1;
                const end = m[3] ? Number(m[3]) - 1 : start;
                void useApp.getState().openFileAt(m[1], start, end);
              } else {
                void useApp.getState().openFile(spec.split(":")[0]);
              }
            };
            return (
              <span className="code-ref" title="点击跳转到源码" onClick={jump}>
                {children}
              </span>
            );
          }
          // External links go to the system browser (main process setWindowOpenHandler intercepts)
          return (
            <a href={href} target="_blank" rel="noreferrer">
              {children}
            </a>
          );
        },
      }}
    >
      {linkifyRefs(prepared)}
    </Markdown>
  );
}
