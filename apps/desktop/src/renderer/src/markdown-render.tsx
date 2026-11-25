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
import { MarkdownCode, MarkdownPre } from "./markdown-embeds";
import { protectMath, remarkMath } from "./markdown-math-plugin";
import { remarkSvg } from "./markdown-svg-plugin";
import { useApp } from "./stores";

const REF_PATTERN = /\[([\w./\\-]+:\d+-\d+)\]/g;
const INLINE_CODE = /(`[^`]*`)/g;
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
      // Leave inline code segments untouched
      return line
        .split(INLINE_CODE)
        .map((part, i) => (i % 2 === 1 ? part : part.replace(REF_PATTERN, "[$1](ref:$1)")))
        .join("");
    })
    .join("\n");
}

export function renderWithRefs(content: string) {
  const { markdown, math } = protectMath(content);
  return (
    <Markdown
      remarkPlugins={[remarkGfm, [remarkMath, math], remarkSvg]}
      urlTransform={(url) => (SAFE_URL.test(url) ? url : "")}
      components={{
        code: MarkdownCode,
        pre: MarkdownPre,
        a: ({ children, href }) => {
          if (href?.startsWith("ref:")) {
            const spec = href.slice(4);
            const m = spec.match(/^(.+):(\d+)-(\d+)$/);
            const jump = () => {
              if (m) {
                void useApp.getState().openFileAt(m[1], Number(m[2]) - 1, Number(m[3]) - 1);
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
      {linkifyRefs(markdown)}
    </Markdown>
  );
}
