/**
 * Math protection: before parsing Markdown, replace `$...$` / `$$...$$` with placeholders so
 * that `*` and `_` inside TeX aren't parsed as emphasis syntax. After parsing, remarkMath
 * restores the placeholders into math nodes.
 */
export interface MathItem {
  tex: string;
  display: boolean;
}

interface MdNode {
  type: string;
  value?: string;
  lang?: string | null;
  meta?: string | null;
  data?: Record<string, unknown>;
  children?: MdNode[];
}

const OPEN = "\uE000";
const CLOSE = "\uE001";
const SENTINEL = new RegExp(`${OPEN}(\\d+)${CLOSE}`, "g");
const FENCE_OPEN = /^\s*(`{3,}|~{3,})/;
const FENCE_CLOSE = /^\s*(`{3,}|~{3,})\s*$/;
const INLINE_CODE = /(`[^`]*`)/g;
const INLINE_MATH =
  /(?<!\\)\$(?![\s$])([^$\n]+?)(?<![\s\\])\$(?!\$)/g;

function sentinelOf(index: number): string {
  return `${OPEN}${index}${CLOSE}`;
}

function protectInline(line: string, items: MathItem[]): string {
  return line
    .split(INLINE_CODE)
    .map((part, index) => {
      if (index % 2 === 1) return part;
      return part.replace(INLINE_MATH, (_whole, tex: string) => {
        const value = tex.trim();
        if (!value) return _whole;
        const id = items.push({ tex: value, display: false }) - 1;
        return sentinelOf(id);
      });
    })
    .join("");
}

function takeBlock(
  lines: string[],
  start: number,
  items: MathItem[],
): { sentinel: string; next: number } | null {
  const match = lines[start].match(/^(\s*)\$\$(.*)$/);
  if (!match) return null;
  const indent = match[1];
  const rest = match[2];
  const inlineClose = rest.indexOf("$$");
  if (inlineClose >= 0) {
    if (rest.slice(inlineClose + 2).trim()) return null;
    const tex = rest.slice(0, inlineClose).trim();
    if (!tex) return null;
    const id = items.push({ tex, display: true }) - 1;
    return { sentinel: `${indent}${sentinelOf(id)}`, next: start };
  }

  const parts = [rest];
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i];
    const close = line.indexOf("$$");
    if (close >= 0) {
      if (line.slice(close + 2).trim()) return null;
      parts.push(line.slice(0, close));
      const tex = parts.join("\n").trim();
      if (!tex) return null;
      const id = items.push({ tex, display: true }) - 1;
      return { sentinel: `${indent}${sentinelOf(id)}`, next: i };
    }
    parts.push(line);
  }
  return null;
}

export function protectMath(source: string): {
  markdown: string;
  math: MathItem[];
} {
  const lines = source.split("\n");
  const items: MathItem[] = [];
  const out: string[] = [];
  let fence: { char: string; length: number } | null = null;
  let inSvg = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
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
    const block = takeBlock(lines, i, items);
    if (block) {
      out.push(block.sentinel);
      i = block.next;
      continue;
    }
    out.push(protectInline(line, items));
  }

  return { markdown: out.join("\n"), math: items };
}

function textOf(node: MdNode): string {
  if (node.type === "text" || node.type === "inlineCode") return node.value ?? "";
  if (node.type === "break" || node.type === "softbreak") return "\n";
  if (node.children) return node.children.map(textOf).join("");
  return "";
}

function mathNode(item: MathItem): MdNode {
  if (item.display) {
    return { type: "code", lang: "math", meta: null, value: item.tex };
  }
  return {
    type: "inlineCode",
    value: item.tex,
    data: { hProperties: { className: ["math-inline"] } },
  };
}

function splitSentinels(value: string, items: MathItem[]): MdNode[] | null {
  const parts: MdNode[] = [];
  let last = 0;
  for (const match of value.matchAll(SENTINEL)) {
    const index = match.index ?? 0;
    const item = items[Number(match[1])];
    if (!item) continue;
    if (index > last) parts.push({ type: "text", value: value.slice(last, index) });
    parts.push(mathNode(item));
    last = index + match[0].length;
  }
  if (parts.length === 0) return null;
  if (last < value.length) parts.push({ type: "text", value: value.slice(last) });
  return parts;
}

function transform(node: MdNode, items: MathItem[]): void {
  if (!node.children || node.type === "code" || node.type === "inlineCode") return;
  for (let i = 0; i < node.children.length; i += 1) {
    const child = node.children[i];
    if (child.type === "paragraph") {
      const only = textOf(child).trim().match(new RegExp(`^${OPEN}(\\d+)${CLOSE}$`));
      const item = only ? items[Number(only[1])] : undefined;
      if (item?.display) {
        node.children[i] = mathNode(item);
        continue;
      }
    }
    if (child.type === "text") {
      const parts = splitSentinels(child.value ?? "", items);
      if (parts) {
        node.children.splice(i, 1, ...parts);
        i += parts.length - 1;
        continue;
      }
    }
    transform(child, items);
  }
}

export function remarkMath(items: MathItem[]) {
  return (tree: MdNode): void => transform(tree, items);
}
