/**
 * Raw <svg> support: react-markdown doesn't render HTML by default, so consecutive html nodes
 * are joined into a complete SVG and replaced with an inline embed node rendered in isolation
 * via a data-URL img.
 */
interface MdNode {
  type: string;
  value?: string;
  data?: Record<string, unknown>;
  children?: MdNode[];
}

const SVG = /<svg\b[\s\S]*?<\/svg\s*>/i;
const SVG_EMBED_CLASS = "svg-embed";

function embedNode(source: string): MdNode {
  return {
    type: "inlineCode",
    value: source,
    data: { hProperties: { className: [SVG_EMBED_CLASS] } },
  };
}

function wrapInline(nodes: MdNode[], parent: MdNode): MdNode[] {
  if (parent.type === "root" || parent.type === "blockquote" || parent.type === "listItem") {
    return [{ type: "paragraph", children: nodes }];
  }
  return nodes;
}

function replaceHtmlRun(node: MdNode, start: number): number {
  const children = node.children;
  if (!children) return start;
  const first = children[start];
  if (first.type !== "html") return start;

  let combined = "";
  for (let i = start; i < children.length; i += 1) {
    const child = children[i];
    if (child.type === "text" && !(child.value ?? "").trim()) {
      combined += child.value ?? "";
      continue;
    }
    if (child.type !== "html") break;
    combined += child.value ?? "";
    const match = combined.match(SVG);
    if (!match) continue;

    const replacement = wrapInline([embedNode(match[0])], node);
    children.splice(start, i - start + 1, ...replacement);
    return start + replacement.length - 1;
  }
  return start;
}

function transform(node: MdNode): void {
  if (!node.children) return;
  for (let i = 0; i < node.children.length; i += 1) {
    const child = node.children[i];
    if (child.type === "html") {
      i = replaceHtmlRun(node, i);
      continue;
    }
    transform(child);
  }
}

export function remarkSvg() {
  return (tree: MdNode): void => transform(tree);
}
