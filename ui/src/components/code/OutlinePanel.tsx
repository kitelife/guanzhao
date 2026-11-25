import type { SymbolNode } from "@guanzhao/protocol";
import { useApp } from "../../stores/app";

const KIND_ICON: Record<string, string> = {
  class: "C",
  interface: "I",
  struct: "S",
  enum: "E",
  function: "ƒ",
  method: "m",
  variable: "v",
  block: "{}",
};

function SymbolRow({ sym, depth }: { sym: SymbolNode; depth: number }) {
  const revealAt = useApp((s) => s.revealAt);
  const currentDoc = useApp((s) => s.currentDoc);
  return (
    <div>
      <div
        className="outline-row"
        style={{ paddingLeft: 8 + depth * 12 }}
        title={sym.signature}
        onClick={() => {
          if (!currentDoc) return;
          revealAt(currentDoc.path, sym.fullRange.start.line, sym.fullRange.end.line);
        }}
      >
        <span className={`kind kind-${sym.kind}`}>{KIND_ICON[sym.kind] ?? "·"}</span>
        <span className="name">{sym.name}</span>
        <span className="line-no">L{sym.fullRange.start.line + 1}</span>
      </div>
      {sym.children.map((c) => (
        <SymbolRow key={c.id} sym={c} depth={depth + 1} />
      ))}
    </div>
  );
}

export function OutlinePanel({ embedded = false }: { embedded?: boolean }) {
  const symbols = useApp((s) => s.currentSymbols);
  const currentDoc = useApp((s) => s.currentDoc);
  if (!currentDoc) return <div className="panel-empty narrow">大纲</div>;
  return (
    <div className="panel">
      {!embedded && <div className="panel-title">结构大纲</div>}
      <div className="tree-scroll">
        {symbols.length === 0 ? (
          <div className="hint padded">未识别到符号（语言暂不支持或文件为空）</div>
        ) : (
          symbols.map((s) => <SymbolRow key={s.id} sym={s} depth={0} />)
        )}
      </div>
    </div>
  );
}
