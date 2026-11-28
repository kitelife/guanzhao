/**
 * CJK-friendly strong emphasis: CommonMark's delimiter "flanking" rules treat a punctuation
 * mark that sits right inside `**…**` (e.g. `**"引用"**`) as unable to open when the
 * character before the delimiter is a CJK letter. The model writes this pattern often, and
 * the raw `**` would then leak into the rendered answer.
 *
 * Inserting a zero-width space just inside such delimiters makes them flanking-safe; the
 * remark transformer strips the marker again before rendering, so the text is unchanged.
 */
const MARK = "\u200B";
const STRONG = /(?<!\*)\*\*((?:(?!\*\*)[^\n])+?)\*\*(?!\*)/g;
const FENCE_OPEN = /^\s*(`{3,}|~{3,})/;
const FENCE_CLOSE = /^\s*(`{3,}|~{3,})\s*$/;
const INLINE_CODE = /(`[^`]*`)/g;

function isPunctuation(ch: string | undefined): boolean {
  return ch !== undefined && /\p{P}/u.test(ch);
}

function needsMarker(inner: string): boolean {
  return isPunctuation(inner[0]) || isPunctuation(inner[inner.length - 1]);
}

function protectInline(line: string): string {
  return line
    .split(INLINE_CODE)
    .map((part, index) => {
      if (index % 2 === 1) return part;
      return part.replace(STRONG, (whole, inner: string) =>
        needsMarker(inner) ? `**${MARK}${inner}${MARK}**` : whole,
      );
    })
    .join("");
}

export function protectCjkStrong(source: string): string {
  const lines = source.split("\n");
  const out: string[] = [];
  let fence: { char: string; length: number } | null = null;
  let inSvg = false;

  for (const line of lines) {
    if (fence) {
      out.push(line);
      const close = line.match(FENCE_CLOSE);
      if (close && close[1][0] === fence.char && close[1].length >= fence.length) {
        fence = null;
      }
      continue;
    }
    const open = line.match(FENCE_OPEN);
    if (open) {
      fence = { char: open[1][0], length: open[1].length };
      out.push(line);
      continue;
    }
    if (inSvg) {
      out.push(line);
      if (/<\/svg\s*>/i.test(line)) inSvg = false;
      continue;
    }
    if (/<svg\b/i.test(line)) {
      out.push(line);
      if (!/<\/svg\s*>/i.test(line)) inSvg = true;
      continue;
    }
    out.push(protectInline(line));
  }

  return out.join("\n");
}

interface TextNode {
  type: string;
  value?: string;
  children?: TextNode[];
}

function strip(node: TextNode): void {
  if (node.type === "text" && node.value) {
    node.value = node.value.split(MARK).join("");
    return;
  }
  for (const child of node.children ?? []) strip(child);
}

export function remarkStripCjkMarkers() {
  return (tree: TextNode): void => strip(tree);
}
