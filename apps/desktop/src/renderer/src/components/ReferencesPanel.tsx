/**
 * 引用面板：展示 LSP「查找引用」结果（跨文件），点击跳转到对应位置。
 * Monaco 的 reference provider 依赖目标文件已有 model，跨文件不可用，
 * 因此由本面板承载（编辑器右键菜单「查找引用」触发）。
 */
import { useApp } from "../stores";

export function ReferencesPanel({ embedded = false }: { embedded?: boolean }) {
  const references = useApp((s) => s.references);
  const referencesFor = useApp((s) => s.referencesFor);
  const openFileAt = useApp((s) => s.openFileAt);

  return (
    <div className="panel references-panel">
      {!embedded && <div className="panel-title">引用</div>}
      <div className="tree-scroll">
        {references === null ? (
          <div className="hint padded">在编辑器中右键选择「查找引用」以查询当前符号。</div>
        ) : references.length === 0 ? (
          <div className="hint padded">
            未找到引用{referencesFor ? `（${referencesFor.path}:L${referencesFor.line + 1}）` : ""}。
          </div>
        ) : (
          <>
            {referencesFor && (
              <div className="hint padded">
                {referencesFor.path}:L{referencesFor.line + 1} 共 {references.length} 处引用
              </div>
            )}
            {references.map((r, i) => (
              <div
                key={`${r.path}:${r.range.start.line}:${i}`}
                className="problem-row"
                onClick={() => void openFileAt(r.path, r.range.start.line, r.range.end.line)}
              >
                <span className="problem-msg">{r.path}</span>
                <span className="line-no">L{r.range.start.line + 1}</span>
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
