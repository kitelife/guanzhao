/**
 * Monaco 只读代码视图（设计文档 5.4）：高亮、行号、折叠、选区/光标回传。
 */
import { useEffect, useMemo, useRef } from "react";
import * as monaco from "monaco-editor";
// monaco-editor 0.58 exports 映射：'./*' → './esm/vs/*.js'
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import JsonWorker from "monaco-editor/language/json/json.worker?worker";
import CssWorker from "monaco-editor/language/css/css.worker?worker";
import HtmlWorker from "monaco-editor/language/html/html.worker?worker";
import TsWorker from "monaco-editor/language/typescript/ts.worker?worker";
import { languageByPath, LANGUAGES } from "@guanzhao/lang-registry";
import { useApp } from "../stores";

/** 相对路径（model.uri 会加前导斜杠） */
function relPathOf(model: monaco.editor.ITextModel): string {
  return model.uri.path.replace(/^\//, "");
}

/**
 * Monaco 侧只注册 hover。
 *
 * 定义/引用**不能**用 Monaco 的 provider 实现：它要求目标文件已有 text model，
 * 而本应用按需加载文件，跨文件结果会落空（之前的实现因此只能"跳到已打开文件"）。
 * 改为 Cmd/Ctrl+Click 与右键菜单走应用自己的 openFileAt 流程（见下方 editor effect）。
 */
let lspProvidersRegistered = false;
function registerLspProviders(): void {
  if (lspProvidersRegistered) return;
  lspProvidersRegistered = true;

  const monacoIds = [...new Set(LANGUAGES.filter((l) => l.lsp).map((l) => l.monacoId))];
  for (const monacoId of monacoIds) {
    monaco.languages.registerHoverProvider(monacoId, {
      provideHover: async (model, position) => {
        const h = await window.guanzhao.lsp.hover(relPathOf(model), {
          line: position.lineNumber - 1,
          column: position.column - 1,
        });
        if (!h || !h.contents.trim()) return null;
        return {
          contents: [{ value: h.contents }],
          range: h.range
            ? new monaco.Range(
                h.range.start.line + 1,
                h.range.start.column + 1,
                h.range.end.line + 1,
                h.range.end.column + 1,
              )
            : undefined,
        };
      },
    });
  }
}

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
  const decorations = useRef<string[]>([]);
  const currentDoc = useApp((s) => s.currentDoc);
  const diagnostics = useApp((s) => s.diagnosticsByPath[currentDoc?.path ?? ""]);
  const notes = useApp((s) => s.notes);
  const beginNote = useApp((s) => s.beginNoteFromSelection);
  const revealRequest = useApp((s) => s.revealRequest);
  const clearReveal = useApp((s) => s.clearReveal);
  const setSelection = useApp((s) => s.setSelection);
  const setCursorLine = useApp((s) => s.setCursorLine);
  const fileNotes = useMemo(
    () => (currentDoc ? notes.filter((n) => n.anchor?.path === currentDoc.path) : []),
    [notes, currentDoc],
  );

  useEffect(() => {
    if (!host.current) return;
    registerLspProviders();
    const ed = monaco.editor.create(host.current, {
      readOnly: true,
      minimap: { enabled: true },
      glyphMargin: true,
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

    // Cmd/Ctrl+Click → 转到定义（走应用自己的打开流程，支持跨文件）
    const gotoDefinition = async (model: monaco.editor.ITextModel, line: number, column: number) => {
      const defs = await window.guanzhao.lsp.definition(relPathOf(model), {
        line: line - 1,
        column: column - 1,
      });
      const def = defs[0];
      if (!def) return;
      await useApp.getState().openFileAt(def.path, def.range.start.line, def.range.end.line);
    };
    const mouseSub = ed.onMouseDown((e) => {
      if (!(e.event.metaKey || e.event.ctrlKey)) return;
      const model = ed.getModel();
      const pos = e.target.position;
      if (!model || !pos) return;
      if (useApp.getState().selection) return; // 有选区时 Cmd+Click 保留多光标语义
      e.event.preventDefault();
      void gotoDefinition(model, pos.lineNumber, pos.column);
    });

    ed.addAction({
      id: "guanzhao.gotoDefinition",
      label: "转到定义",
      contextMenuGroupId: "navigation",
      contextMenuOrder: 1,
      run: (editor) => {
        const model = editor.getModel();
        const pos = editor.getPosition();
        if (model && pos) void gotoDefinition(model, pos.lineNumber, pos.column);
      },
    });
    ed.addAction({
      id: "guanzhao.findReferences",
      label: "查找引用",
      contextMenuGroupId: "navigation",
      contextMenuOrder: 2,
      run: (editor) => {
        const model = editor.getModel();
        const pos = editor.getPosition();
        if (!model || !pos) return;
        void useApp.getState().findReferences(relPathOf(model), {
          line: pos.lineNumber - 1,
          column: pos.column - 1,
        });
      },
    });

    return () => {
      selSub.dispose();
      curSub.dispose();
      mouseSub.dispose();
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

  // LSP 诊断 → Monaco markers
  useEffect(() => {
    const ed = editor.current;
    const model = ed?.getModel();
    if (!model) return;
    const markers = (diagnostics ?? []).map((d) => ({
      severity:
        d.severity === 1
          ? monaco.MarkerSeverity.Error
          : d.severity === 2
            ? monaco.MarkerSeverity.Warning
            : d.severity === 3
              ? monaco.MarkerSeverity.Info
              : monaco.MarkerSeverity.Hint,
      message: d.message,
      source: d.source,
      startLineNumber: d.range.start.line + 1,
      startColumn: d.range.start.column + 1,
      endLineNumber: d.range.end.line + 1,
      endColumn: d.range.end.column + 1,
    }));
    monaco.editor.setModelMarkers(model, "lsp", markers);
  }, [diagnostics, currentDoc]);

  // 引用跳转：reveal 到行并高亮范围
  useEffect(() => {
    const ed = editor.current;
    if (!ed || !revealRequest || revealRequest.path !== currentDoc?.path) return;
    const { startLine, endLine } = revealRequest;
    ed.revealLineInCenter(startLine + 1);
    ed.setSelection(
      new monaco.Range(startLine + 1, 1, endLine + 1, 1),
    );
    clearReveal();
  }, [revealRequest, currentDoc, clearReveal]);

  // 笔记锚点 → Monaco 行装饰（行号槽图标 + 概览尺）
  useEffect(() => {
    const ed = editor.current;
    if (!ed) return;
    const next = fileNotes.flatMap((n) => {
      if (!n.anchor) return [];
      return [
        {
          range: new monaco.Range(
            n.anchor.startLine + 1,
            1,
            n.anchor.endLine + 1,
            1,
          ),
          options: {
            isWholeLine: true,
            glyphMarginClassName: "note-glyph",
            glyphMarginHoverMessage: {
              value: `**${n.title}**\n\n${n.body.slice(0, 500)}`,
            },
            overviewRuler: {
              color: "#4c9aff",
              position: monaco.editor.OverviewRulerLane.Right,
            },
          },
        },
      ];
    });
    decorations.current = ed.deltaDecorations(decorations.current, next);
  }, [fileNotes, currentDoc]);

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
        <span className="spacer" />
        {fileNotes.length > 0 && (
          <span className="badge badge-note" title="当前文件笔记数">
            {fileNotes.length} 条笔记
          </span>
        )}
        <button className="ghost" onClick={beginNote} title="选中代码或光标定位后添加笔记">
          ＋ 笔记
        </button>
      </div>
      <div className="codeview-host" ref={host} />
    </div>
  );
}
