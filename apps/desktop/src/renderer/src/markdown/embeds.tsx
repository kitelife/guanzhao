/**
 * Markdown embed rendering: KaTeX inline/block math and SVG diagrams.
 */
import { useEffect, useMemo, useState, type ComponentPropsWithoutRef } from "react";
import katex from "katex";
import "katex/dist/katex.min.css";

interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: { className?: string | string[] };
  children?: HastNode[];
}

const MATH_LANG = /(?:^|\s)language-(?:math|latex|tex)(?:\s|$)/i;
const SVG_LANG = /(?:^|\s)language-(?:svg|xml|html)(?:\s|$)/i;
const MERMAID_LANG = /(?:^|\s)language-(?:mermaid|mmd)(?:\s|$)/i;
const INLINE_MATH_CLASS = "math-inline";
const SVG_EMBED_CLASS = "svg-embed";
const SVG_NS = "http://www.w3.org/2000/svg";

function hastTextOf(node: HastNode): string {
  if (node.type === "text") return node.value ?? "";
  return (node.children ?? []).map(hastTextOf).join("");
}

function katexHtml(tex: string, displayMode: boolean): string {
  try {
    return katex.renderToString(tex, {
      displayMode,
      throwOnError: false,
      strict: false,
      trust: false,
    });
  } catch {
    return "";
  }
}

function svgDataUrl(source: string): string | null {
  if (!/<\/svg\s*>/i.test(source)) return null;
  const doc = new DOMParser().parseFromString(source, "text/html");
  const svg = doc.querySelector("svg");
  if (!svg) return null;
  const clone = svg.cloneNode(true) as Element;
  if (!clone.hasAttribute("xmlns")) clone.setAttribute("xmlns", SVG_NS);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
    new XMLSerializer().serializeToString(clone),
  )}`;
}

function MathFormula({
  tex,
  displayMode,
  className,
}: {
  tex: string;
  displayMode: boolean;
  className: string;
}) {
  const html = useMemo(() => katexHtml(tex, displayMode), [tex, displayMode]);
  if (!html) {
    return displayMode ? (
      <pre className="math-source">{tex}</pre>
    ) : (
      <code>{tex}</code>
    );
  }
  return (
    <span className={className} dangerouslySetInnerHTML={{ __html: html }} />
  );
}

export function MathInline({ tex }: { tex: string }) {
  return <MathFormula tex={tex} displayMode={false} className="math-inline" />;
}

export function MathBlock({ tex }: { tex: string }) {
  return <MathFormula tex={tex} displayMode className="math-block" />;
}

export function SvgDiagram({ source }: { source: string }) {
  const url = useMemo(() => svgDataUrl(source), [source]);
  if (!url) return <pre className="svg-source">{source}</pre>;
  return <img className="svg-diagram" src={url} alt="SVG 图" />;
}

export function MermaidDiagram({ source }: { source: string }) {
  const [svg, setSvg] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    // During streaming the source changes every few tens of milliseconds; wait for a pause
    // before parsing, without interrupting results that are already finished.
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const { render } = await import("pele");
          const result = render(source.trim());
          if (!cancelled) setSvg(result.svg);
        } catch {
          if (!cancelled) setSvg(null);
        }
      })();
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [source]);

  if (!svg) return <pre className="mermaid-source">{source}</pre>;
  return (
    <div
      className="mermaid-diagram"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}

type MarkdownCodeProps = ComponentPropsWithoutRef<"code"> & {
  node?: unknown;
};

type MarkdownPreProps = ComponentPropsWithoutRef<"pre"> & {
  node?: { children?: HastNode[] };
};

export function MarkdownCode({
  className,
  children,
  node: _node,
  ...props
}: MarkdownCodeProps) {
  const classes = className?.split(/\s+/) ?? [];
  if (classes.includes(INLINE_MATH_CLASS)) {
    return <MathInline tex={String(children ?? "")} />;
  }
  if (classes.includes(SVG_EMBED_CLASS)) {
    return <SvgDiagram source={String(children ?? "")} />;
  }
  return (
    <code className={className} {...props}>
      {children}
    </code>
  );
}

export function MarkdownPre({
  node,
  children,
  ...props
}: MarkdownPreProps) {
  const code = node?.children?.find(
    (child) => child.type === "element" && child.tagName === "code",
  );
  const className = Array.isArray(code?.properties?.className)
    ? code.properties.className.join(" ")
    : code?.properties?.className;
  if (code && className) {
    const source = hastTextOf(code);
    if (MATH_LANG.test(className)) return <MathBlock tex={source} />;
    if (MERMAID_LANG.test(className)) return <MermaidDiagram source={source} />;
    if (SVG_LANG.test(className) && /<svg\b/i.test(source)) {
      return <SvgDiagram source={source} />;
    }
  }
  return <pre {...props}>{children}</pre>;
}
