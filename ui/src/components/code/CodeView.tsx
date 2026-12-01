/**
 * Monaco read-only code view (design doc 5.4): highlighting, line numbers, folding,
 * selection/cursor reporting.
 *
 * Compatibility fallback: on some WebKit versions (especially with EditContext enabled)
 * Monaco may be created successfully yet render nothing; when detected, switch to a
 * plain-text view with line numbers so the code stays readable at all times.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import * as monaco from "monaco-editor";
// monaco-editor 0.58 export map: './*' → './esm/vs/*.js'
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import JsonWorker from "monaco-editor/language/json/json.worker?worker";
import CssWorker from "monaco-editor/language/css/css.worker?worker";
import HtmlWorker from "monaco-editor/language/html/html.worker?worker";
import TsWorker from "monaco-editor/language/typescript/ts.worker?worker";
import { languageByPath, LANGUAGES } from "@guanzhao/lang-registry";
import type { TextDocument } from "@guanzhao/protocol";
import { editorFontSize, editorFontStack } from "../../lib/fonts";
import { isCancellationReason } from "../../lib/errors";
import { useApp } from "../../stores/app";
import { EditorTabs } from "./EditorTabs";
import { FileBreadcrumb } from "./FileBreadcrumb";

/** Relative path (model.uri adds a leading slash) */
function relPathOf(model: monaco.editor.ITextModel): string {
  return model.uri.path.replace(/^\//, "");
}

/** Line height scales with font size to keep the same visual density as 13px / 20px. */
function codeLineHeight(size: number): number {
  return Math.max(16, Math.round(size * 1.55));
}

/**
 * Only hover is registered on the Monaco side.
 *
 * Definition/references/implementation **cannot** use Monaco providers: they require the
 * target file to already have a text model, but this app loads files on demand, so cross-file
 * results would come up empty (the earlier implementation could therefore only jump to open files).
 * Instead, Cmd/Ctrl+Click and the context menu use the app's own openFileAt flow
 * (see the editor effect below).
 */
let lspProvidersRegistered = false;
function registerLspProviders(): void {
  if (lspProvidersRegistered) return;
  lspProvidersRegistered = true;

  const monacoIds = [...new Set(LANGUAGES.filter((l) => l.lsp).map((l) => l.monacoId))];
  for (const monacoId of monacoIds) {
    monaco.languages.registerHoverProvider(monacoId, {
      provideHover: async (model, position) => {
        try {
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
        } catch {
          // Hover is best-effort; cancelled/failed LSP requests must not surface as errors.
          return null;
        }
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

/** Reset host: Monaco treats the given element as its own root, so it must be clean before reuse */
function resetHost(host: HTMLDivElement): void {
  host.innerHTML = "";
  host.removeAttribute("tabindex");
  host.removeAttribute("data-mode-id");
  host.className = "codeview-host";
  host.removeAttribute("style");
}

function CodeFallback({
  doc,
  reason,
  onRetry,
}: {
  doc: TextDocument;
  reason: string;
  onRetry: () => void;
}) {
  const lines = useMemo(() => {
    const all = doc.text.split("\n");
    return all.length > 5000 ? all.slice(0, 5000) : all;
  }, [doc.text]);
  return (
    <div className="code-fallback">
      <div className="code-fallback-note">
        <span>{reason}</span>
        {doc.text.split("\n").length > 5000 && <span>（仅显示前 5000 行）</span>}
        <span className="spacer" />
        <button className="ghost" onClick={onRetry}>
          重试编辑器
        </button>
      </div>
      <div className="code-fallback-scroll">
        <pre className="code-fallback-text">
          {lines.map((line, index) => (
            <div className="code-fallback-line" key={index}>
              <span className="code-fallback-ln">{index + 1}</span>
              <span className="code-fallback-code">{line || " "}</span>
            </div>
          ))}
        </pre>
      </div>
    </div>
  );
}

export function CodeView() {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const decorations = useRef<string[]>([]);
  /** Keep each tab's scroll position while switching files. */
  const scrollPositions = useRef<Record<string, number>>({});
  const currentDoc = useApp((s) => s.currentDoc);
  const theme = useApp((s) => s.theme);
  const fonts = useApp((s) => s.fonts);
  const diagnostics = useApp((s) => s.diagnosticsByPath[currentDoc?.path ?? ""]);
  const notes = useApp((s) => s.notes);
  const beginNote = useApp((s) => s.beginNoteFromSelection);
  const revealRequest = useApp((s) => s.revealRequest);
  const clearReveal = useApp((s) => s.clearReveal);
  const setSelection = useApp((s) => s.setSelection);
  const setCursorLine = useApp((s) => s.setCursorLine);
  const setMonacoStatus = useApp((s) => s.setMonacoStatus);
  const [fallback, setFallback] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);
  const fileNotes = useMemo(
    () => (currentDoc ? notes.filter((n) => n.anchor?.path === currentDoc.path) : []),
    [notes, currentDoc],
  );

  useEffect(() => {
    monaco.editor.setTheme(theme === "dark" ? "vs-dark" : "vs");
  }, [theme]);

  useEffect(() => {
    const size = editorFontSize(fonts);
    editor.current?.updateOptions({
      fontFamily: editorFontStack(fonts),
      fontSize: size,
      lineHeight: codeLineHeight(size),
    });
  }, [fonts]);

  useEffect(() => {
    if (!host.current) return;
    registerLspProviders();
    resetHost(host.current);
    let ed: monaco.editor.IStandaloneCodeEditor;
    try {
      ed = monaco.editor.create(host.current, {
        readOnly: true,
        minimap: { enabled: true },
        glyphMargin: true,
        fontSize: editorFontSize(fonts),
        fontFamily: editorFontStack(fonts),
        lineHeight: codeLineHeight(editorFontSize(fonts)),
        automaticLayout: false,
        // On some WebKit versions (Safari 26 / WKWebView) the EditContext path
        // prevents the editor from rendering, so force the mature textarea input channel.
        editContext: false,
        scrollBeyondLastLine: false,
        renderWhitespace: "none",
        theme: theme === "dark" ? "vs-dark" : "vs",
      });
    } catch (err) {
      const message = `Monaco 初始化失败：${(err as Error).message}`;
      setFallback(message);
      setMonacoStatus(`failed: ${message}`);
      return;
    }
    editor.current = ed;

    const layout = () => {
      try {
        ed.layout();
      } catch {
        /* disposed */
      }
    };
    layout();
    requestAnimationFrame(layout);
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && host.current) {
      observer = new ResizeObserver(layout);
      observer.observe(host.current);
    }
    window.addEventListener("resize", layout);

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

    // Keep the store's scroll offsets fresh for per-project reading-state persistence.
    let scrollTimer: ReturnType<typeof setTimeout> | undefined;
    const scrollSub = ed.onDidScrollChange(() => {
      if (scrollTimer) clearTimeout(scrollTimer);
      scrollTimer = setTimeout(() => {
        const model = ed.getModel();
        if (model) useApp.getState().setDocScrollTop(relPathOf(model), ed.getScrollTop());
      }, 150);
    });

    // Cmd/Ctrl+Click → go to definition (via the app's own open flow, cross-file aware)
    const gotoDefinition = async (model: monaco.editor.ITextModel, line: number, column: number) => {
      try {
        const defs = await window.guanzhao.lsp.definition(relPathOf(model), {
          line: line - 1,
          column: column - 1,
        });
        const def = defs[0];
        if (!def) return;
        await useApp.getState().openFileAt(def.path, def.range.start.line, def.range.end.line);
      } catch (err) {
        if (!isCancellationReason(err)) {
          useApp.getState().reportNotice(`转到定义失败：${(err as Error).message}`);
        }
      }
    };
    const mouseSub = ed.onMouseDown((e) => {
      if (!(e.event.metaKey || e.event.ctrlKey)) return;
      const model = ed.getModel();
      const pos = e.target.position;
      if (!model || !pos) return;
      if (useApp.getState().selection) return; // with a selection, preserve Cmd+Click multi-cursor semantics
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
      id: "guanzhao.gotoImplementation",
      label: "转到实现",
      contextMenuGroupId: "navigation",
      contextMenuOrder: 3,
      run: (editor) => {
        const model = editor.getModel();
        const pos = editor.getPosition();
        if (!model || !pos) return;
        void useApp.getState().goToImplementation(relPathOf(model), {
          line: pos.lineNumber - 1,
          column: pos.column - 1,
        });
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
      window.removeEventListener("resize", layout);
      observer?.disconnect();
      selSub.dispose();
      curSub.dispose();
      scrollSub.dispose();
      if (scrollTimer) clearTimeout(scrollTimer);
      mouseSub.dispose();
      ed.dispose();
      editor.current = null;
      if (host.current) resetHost(host.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const ed = editor.current;
    if (!ed) return;
    if (!currentDoc) {
      ed.setModel(null);
      setFallback(null);
      return;
    }
    const uri = monaco.Uri.file(currentDoc.path);
    const existing = monaco.editor.getModel(uri);
    if (existing) existing.dispose();
    const model = monaco.editor.createModel(
      currentDoc.text,
      languageByPath(currentDoc.path)?.monacoId ?? "plaintext",
      uri,
    );
    const path = currentDoc.path;
    const projectRoot = useApp.getState().rootPath;
    ed.setModel(model);
    ed.layout();
    const savedTop = scrollPositions.current[path] ?? useApp.getState().scrollTops[path];
    if (savedTop) ed.setScrollTop(savedTop);
    return () => {
      if (
        editor.current === ed &&
        ed.getModel() === model &&
        useApp.getState().rootPath === projectRoot
      ) {
        const top = ed.getScrollTop();
        scrollPositions.current[path] = top;
        useApp.getState().setDocScrollTop(path, top);
      }
      model.dispose();
    };
  }, [currentDoc?.path]);

  // External reloads keep the same tab/model; update its text in place so the view,
  // scroll position, and undo-free reading flow are not torn down.
  useEffect(() => {
    if (!currentDoc) return;
    const ed = editor.current;
    if (!ed) return;
    const model = ed.getModel();
    if (!model || model.uri.toString() !== monaco.Uri.file(currentDoc.path).toString()) return;
    if (model.getValue() === currentDoc.text) return;
    const top = ed.getScrollTop();
    model.setValue(currentDoc.text);
    ed.setScrollTop(top);
  }, [currentDoc]);

  // Render verification: Monaco may "create successfully but render an empty view"
  // (WebKit/EditContext compatibility). If .view-line is still absent after several
  // frames, fall back to the plain-text view so the code stays visible.
  useEffect(() => {
    if (!currentDoc) return;
    let cancelled = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const reason = "Monaco 未能在当前 WebView 中渲染编辑器，已切换为纯文本视图（悬停/跳转暂不可用）。";

    const verify = () => {
      if (cancelled) return;
      const root = host.current;
      const ed = editor.current;
      const model = ed?.getModel();
      const lineCount = model?.getLineCount() ?? 0;
      const rendered = root ? root.querySelectorAll(".view-line").length : 0;
      const viewLines = root?.querySelector<HTMLElement>(".view-lines");
      const height = viewLines?.getBoundingClientRect().height ?? 0;
      if (rendered > 0 && height > 0) {
        setFallback(null);
        setMonacoStatus("ok");
        return;
      }
      if (lineCount <= 1 && height > 0) {
        setFallback(null);
        setMonacoStatus("ok");
        return;
      }
      attempt += 1;
      if (attempt >= 6) {
        setFallback(reason);
        setMonacoStatus(`failed: no view-lines after ${attempt} checks`);
        return;
      }
      timer = setTimeout(verify, attempt * 250);
    };
    timer = setTimeout(verify, 120);

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [currentDoc, retryTick, setMonacoStatus]);

  // LSP diagnostics → Monaco markers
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

  // Reference jump: reveal the line and highlight the range
  useEffect(() => {
    const ed = editor.current;
    if (!ed || !revealRequest || revealRequest.path !== currentDoc?.path) return;
    const { startLine, endLine } = revealRequest;
    ed.revealLineInCenter(startLine + 1);
    ed.setSelection(new monaco.Range(startLine + 1, 1, endLine + 1, 1));
    clearReveal();
  }, [revealRequest, currentDoc, clearReveal]);

  // Note anchors → Monaco line decorations (glyph margin icon + overview ruler)
  useEffect(() => {
    const ed = editor.current;
    if (!ed) return;
    const next = fileNotes.flatMap((n) => {
      if (!n.anchor) return [];
      return [
        {
          range: new monaco.Range(n.anchor.startLine + 1, 1, n.anchor.endLine + 1, 1),
          options: {
            isWholeLine: true,
            glyphMarginClassName: "note-glyph",
            glyphMarginHoverMessage: { value: `**${n.title}**\n\n${n.body.slice(0, 500)}` },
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

  // Note: the host must always stay mounted. Monaco is created inside `useEffect(..., [])`,
  // so an early return in the empty state (no host) means the editor is never created.
  return (
    <div className="codeview">
      <EditorTabs />
      {currentDoc && (
        <div className="codeview-header">
          <FileBreadcrumb path={currentDoc.path} />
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
      )}
      <div className="codeview-body">
        <div className="codeview-host" ref={host} />
        {!currentDoc && (
          <div className="codeview-empty">
            <p>选择左侧文件开始阅读</p>
            <p className="hint">选中代码或把光标放进函数后，在右侧提问</p>
          </div>
        )}
        {fallback && currentDoc && (
          <CodeFallback
            doc={currentDoc}
            reason={fallback}
            onRetry={() => {
              setFallback(null);
              editor.current?.layout();
              setRetryTick((n) => n + 1);
            }}
          />
        )}
      </div>
    </div>
  );
}
