/**
 * Problems panel: aggregates LSP diagnostics; clicking one jumps to the location.
 */
import { useApp } from "../../stores/app";

const SEV_LABEL: Record<number, string> = {
  1: "错误",
  2: "警告",
  3: "信息",
  4: "提示",
};
const SEV_CLASS: Record<number, string> = {
  1: "sev-error",
  2: "sev-warning",
  3: "sev-info",
  4: "sev-hint",
};

export function ProblemsPanel({ embedded = false }: { embedded?: boolean }) {
  const diagnosticsByPath = useApp((s) => s.diagnosticsByPath);
  const openDocs = useApp((s) => s.openDocs);
  const openFileAt = useApp((s) => s.openFileAt);
  const openPaths = new Set(openDocs.map((doc) => doc.path));
  const entries = Object.entries(diagnosticsByPath).filter(
    ([file, ds]) => ds.length > 0 && openPaths.has(file),
  );
  const total = entries.reduce((n, [, ds]) => n + ds.length, 0);

  return (
    <div className="panel problems-panel">
      {!embedded && <div className="panel-title">问题（{total}）</div>}
      <div className="tree-scroll">
        {entries.length === 0 ? (
          <div className="hint padded">已打开文件暂无诊断（LSP 未就绪或无问题）</div>
        ) : (
          entries.map(([file, ds]) => (
            <div key={file}>
              <div className="problems-file">{file}</div>
              {ds.map((d, i) => (
                <div
                  key={i}
                  className="problem-row"
                  onClick={() => void openFileAt(file, d.range.start.line, d.range.end.line)}
                >
                  <span className={`sev ${SEV_CLASS[d.severity] ?? "sev-hint"}`}>
                    {SEV_LABEL[d.severity] ?? "?"}
                  </span>
                  <span className="problem-msg">{d.message}</span>
                  <span className="line-no">L{d.range.start.line + 1}</span>
                </div>
              ))}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
