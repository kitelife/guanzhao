/**
 * Clickable code anchor chip: opens the source file and selects the referenced range.
 * `endLine` is omitted for whole-file scopes, where only the file name is meaningful.
 */
import { useApp } from "../../stores/app";

function baseName(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx >= 0 ? path.slice(idx + 1) : path;
}

export function ScopeChip({
  path,
  startLine,
  endLine,
}: {
  path: string;
  startLine: number;
  endLine?: number;
}) {
  const full = endLine === undefined ? path : `${path}:L${startLine + 1}-L${endLine + 1}`;
  return (
    <button
      type="button"
      className="msg-scope"
      title={`打开 ${full}`}
      onClick={() =>
        void useApp.getState().openFileAt(path, startLine, endLine ?? startLine)
      }
    >
      <span className="msg-scope-file">{baseName(path)}</span>
      {endLine !== undefined && (
        <span className="msg-scope-range">{`:L${startLine + 1}-L${endLine + 1}`}</span>
      )}
    </button>
  );
}
