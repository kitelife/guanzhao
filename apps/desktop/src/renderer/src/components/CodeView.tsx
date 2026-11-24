/**
 * Monaco 只读代码视图（设计文档 5.4）：高亮、行号、折叠、选区/光标回传。
 */
import { useEffect, useRef } from "react";
import * as monaco from "monaco-editor";
// monaco-editor 0.58 exports 映射：'./*' → './esm/vs/*.js'
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import JsonWorker from "monaco-editor/language/json/json.worker?worker";
import CssWorker from "monaco-editor/language/css/css.worker?worker";
import HtmlWorker from "monaco-editor/language/html/html.worker?worker";
import TsWorker from "monaco-editor/language/typescript/ts.worker?worker";
import { languageByPath } from "@guanzhao/lang-registry";
import { useApp } from "../stores";

self.MonacoEnvironment = {
  getWorker(_id: string, label: string) {
    switch (label) {
      case "json":
        return new JsonWorker();
      case "css":
      case "scss":
      case "less":
        return new CssWorker();
      case "html":
      case "handlebars":
      case "razor":
        return new HtmlWorker();
      case "typescript":
      case "javascript":
        return new TsWorker();
      default:
        return new EditorWorker();
    }
  },
};

export function CodeView() {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const currentDoc = useApp((s) => s.currentDoc);
  const setSelection = useApp((s) => s.setSelection);
  const setCursorLine = useApp((s) => s.setCursorLine);

  useEffect(() => {
    if (!host.current) return;
    const ed = monaco.editor.create(host.current, {
      readOnly: true,
      minimap: { enabled: true },
      fontSize: 13,
      lineHeight: 20,
      automaticLayout: true,
      scrollBeyondLastLine: false,
      renderWhitespace: "none",
      theme: "vs-dark",
    });
    editor.current = ed;

    const selSub = ed.onDidChangeCursorSelection((e) => {
      const r = e.selection;
      if (r.isEmpty()) {
        setSelection(null);
      } else {
        setSelection({
          start: { line: r.startLineNumber - 1, column: r.startColumn - 1 },
          end: { line: r.endLineNumber - 1, column: r.endColumn - 1 },
        });
      }
    });
    const curSub = ed.onDidChangeCursorPosition((e) => setCursorLine(e.position.lineNumber - 1));

    return () => {
      selSub.dispose();
      curSub.dispose();
      ed.dispose();
      editor.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const ed = editor.current;
    if (!ed) return;
    if (!currentDoc) {
      ed.setModel(null);
      return;
    }
    const model = monaco.editor.createModel(
      currentDoc.text,
      languageByPath(currentDoc.path)?.monacoId ?? "plaintext",
      monaco.Uri.file(currentDoc.path),
    );
    ed.setModel(model);
    return () => model.dispose();
  }, [currentDoc]);

  if (!currentDoc) {
    return (
      <div className="panel-empty">
        <p>选择左侧文件开始阅读</p>
        <p className="hint">选中代码或把光标放进函数后，在右侧提问</p>
      </div>
    );
  }
  return (
    <div className="codeview">
      <div className="codeview-header">
        <span className="path">{currentDoc.path}</span>
        {currentDoc.truncated && <span className="badge">文件过大，已截断显示</span>}
      </div>
      <div className="codeview-host" ref={host} />
    </div>
  );
}
