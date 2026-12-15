/**
 * Settings page: modal; language server status/install guidance; ContextProvider; index and vectors.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useApp } from "../../stores/app";
import { Field, SectionHead } from "./primitives";
import { DepsSection } from "./DepsSection";
import { EmbeddingSection, type EmbeddingDraft } from "./EmbeddingSection";
import { ShortcutSettings } from "./ShortcutSettings";
import { TerminalSection } from "./TerminalSection";
import {
  defaultFontSize,
  defaultFontStack,
  emptyFontSettings,
  fontStack,
  MAX_FONT_SIZE,
  MIN_FONT_SIZE,
  type FontGroupSettings,
  type FontRegion,
  type FontSettings,
} from "../../lib/fonts";
import { listSystemFonts } from "../../lib/system-fonts";
import type {
  ContextProviderInfo,
  EmbeddingConfigView,
  LspServerStatus,
  ProviderConfig,
} from "@guanzhao/protocol";

interface ProviderDraft {
  kind: string;
  endpoint: string;
  model: string;
  contextWindow: number;
  maxTokens: number;
}

type SectionID =
  | "appearance"
  | "shortcuts"
  | "terminal"
  | "lsp"
  | "model"
  | "providers"
  | "embedding"
  | "deps"
  | "diagnostics";

const SECTIONS: { id: SectionID; label: string }[] = [
  { id: "appearance", label: "外观与字体" },
  { id: "shortcuts", label: "快捷键" },
  { id: "terminal", label: "终端" },
  { id: "lsp", label: "语言服务" },
  { id: "model", label: "模型与对话" },
  { id: "providers", label: "上下文提供者" },
  { id: "embedding", label: "语义检索" },
  { id: "deps", label: "依赖源" },
  { id: "diagnostics", label: "诊断与维护" },
];

const MIN_TOOL_ROUNDS = 1;
const MAX_TOOL_ROUNDS = 50;

const FONT_GROUP_LABELS: Record<
  FontRegion,
  { title: string; desc: string; sample: string }
> = {
  sidebar: {
    title: "文件 / 大纲 / 问题 / 引用",
    desc: "左侧面板中的文件树、结构大纲、诊断与引用列表。",
    sample: "src/App.tsx · 结构大纲 · L42",
  },
  editor: {
    title: "编辑器内容",
    desc: "Monaco 代码视图及其纯文本回退视图。",
    sample: 'func main() { fmt.Println("观照") }',
  },
  chat: {
    title: "提问 / 笔记",
    desc: "右侧提问与笔记列，含笔记编辑弹窗。",
    sample: "这段代码为什么要在这里加锁？",
  },
};

function FontGroupCard({
  region,
  value,
  fontOptions,
  onChange,
}: {
  region: FontRegion;
  value: FontGroupSettings;
  fontOptions: string[];
  onChange: (next: FontGroupSettings) => void;
}) {
  const meta = FONT_GROUP_LABELS[region];
  const previewFamily = fontStack(value) || defaultFontStack(region);
  const previewSize = value.size || defaultFontSize(region);
  const sizeId = `settings-font-${region}-size`;
  return (
    <section className="font-group" aria-labelledby={`settings-font-${region}-title`}>
      <header className="font-group-head">
        <h4 id={`settings-font-${region}-title`}>{meta.title}</h4>
        <p>{meta.desc}</p>
      </header>
      <div className="font-group-fields">
        <Field
          id={`settings-font-${region}-english`}
          label="英文字体"
          help="留空跟随系统默认"
        >
          <select
            id={`settings-font-${region}-english`}
            className="settings-input font-select"
            value={value.english}
            onChange={(e) => onChange({ ...value, english: e.target.value })}
          >
            <option value="">跟随系统默认</option>
            {fontOptions.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </Field>
        <Field
          id={`settings-font-${region}-chinese`}
          label="中文回退字体"
          help="英文字体缺字时回退到该字体"
        >
          <select
            id={`settings-font-${region}-chinese`}
            className="settings-input font-select"
            value={value.chinese}
            onChange={(e) => onChange({ ...value, chinese: e.target.value })}
          >
            <option value="">不设置（跟随系统）</option>
            {fontOptions.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </Field>
        <Field
          id={sizeId}
          label="字号"
          help={`${MIN_FONT_SIZE}–${MAX_FONT_SIZE}px，留空用默认 ${defaultFontSize(region)}px`}
        >
          <input
            id={sizeId}
            className="settings-input narrow"
            type="number"
            min={MIN_FONT_SIZE}
            max={MAX_FONT_SIZE}
            step={1}
            value={value.size || ""}
            placeholder={String(defaultFontSize(region))}
            onChange={(e) =>
              onChange({
                ...value,
                size: e.target.value === "" ? 0 : Number(e.target.value),
              })
            }
          />
          <span className="settings-unit">px</span>
        </Field>
      </div>
      <p
        className="font-preview font-group-preview"
        style={{ fontFamily: previewFamily, fontSize: `${previewSize}px` }}
      >
        {meta.sample}
      </p>
    </section>
  );
}

export function SettingsPane({
  onClose,
  returnFocus,
}: {
  onClose: () => void;
  /** Element that opened the dialog; focus returns here on close. */
  returnFocus?: { current: HTMLElement | null };
}) {
  const theme = useApp((s) => s.theme);
  const setTheme = useApp((s) => s.setTheme);
  const tabLayout = useApp((s) => s.tabLayout);
  const setTabLayout = useApp((s) => s.setTabLayout);
  const fonts = useApp((s) => s.fonts);
  const saveFonts = useApp((s) => s.saveFonts);
  const monacoStatus = useApp((s) => s.monacoStatus);
  const [fontDraft, setFontDraft] = useState<FontSettings>(fonts);
  const [fontMsg, setFontMsg] = useState("");
  const [savingFonts, setSavingFonts] = useState(false);
  const [systemFonts, setSystemFonts] = useState<string[] | null>(null);
  const [fontsError, setFontsError] = useState("");
  const [lspList, setLspList] = useState<LspServerStatus[]>([]);
  const [pathEnv, setPathEnv] = useState("");
  const [refreshingLsp, setRefreshingLsp] = useState(false);
  const [providers, setProviders] = useState<ContextProviderInfo[]>([]);
  const [installing, setInstalling] = useState<string | null>(null);
  const [installOutput, setInstallOutput] = useState("");
  const [section, setSection] = useState<SectionID>("appearance");
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 });
  }, [section]);

  const [provider, setProvider] = useState<ProviderConfig | null>(null);
  const [providerDraft, setProviderDraft] = useState<ProviderDraft>({
    kind: "anthropic",
    endpoint: "",
    model: "",
    contextWindow: 128000,
    maxTokens: 0,
  });
  const [providerKeyInput, setProviderKeyInput] = useState("");
  // The dialog is opened programmatically (no Dialog.Trigger), so Radix cannot restore
  // focus on close by itself: remember the opener, falling back to whatever was focused.
  const returnFocusRef = useRef<HTMLElement | null>(null);
  if (returnFocusRef.current === null) {
    returnFocusRef.current =
      returnFocus?.current ??
      (typeof document !== "undefined" ? (document.activeElement as HTMLElement | null) : null);
  }
  const [providerMsg, setProviderMsg] = useState("");
  const [savingProvider, setSavingProvider] = useState(false);

  const [toolRounds, setToolRounds] = useState<number | null>(null);
  const [toolRoundsDraft, setToolRoundsDraft] = useState(16);
  const [toolRoundsMsg, setToolRoundsMsg] = useState("");
  const [savingToolRounds, setSavingToolRounds] = useState(false);

  const [embedding, setEmbedding] = useState<EmbeddingConfigView | null>(null);
  const [embeddingDraft, setEmbeddingDraft] = useState<EmbeddingDraft>({
    enabled: false,
    mode: "remote",
    endpoint: "",
    model: "",
    batchSize: 32,
    runtimePath: "",
    modelPath: "",
    manifestPath: "",
  });
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [embeddingMsg, setEmbeddingMsg] = useState("");
  const [savingEmbedding, setSavingEmbedding] = useState(false);

  const applyProvider = (v: ProviderConfig) => {
    setProvider(v);
    setProviderDraft({
      kind: v.kind,
      endpoint: v.endpoint,
      model: v.model,
      contextWindow: v.contextWindow,
      maxTokens: v.maxTokens ?? 0,
    });
  };

  const applyEmbedding = (v: EmbeddingConfigView) => {
    setEmbedding(v);
    setEmbeddingDraft({
      enabled: v.enabled,
      mode: v.mode || "remote",
      endpoint: v.endpoint,
      model: v.model,
      batchSize: v.batchSize,
      runtimePath: v.runtimePath || "",
      modelPath: v.modelPath || "",
      manifestPath: v.manifestPath || "",
    });
  };

  const refresh = async () => {
    setLspList(await window.guanzhao.settings.lspStatus());
    setPathEnv(await window.guanzhao.settings.pathEnv());
    applyProvider(await window.guanzhao.settings.providerConfig());
    const rounds = await window.guanzhao.settings.maxToolRounds();
    setToolRounds(rounds);
    setToolRoundsDraft(rounds);
    setProviders(await window.guanzhao.settings.contextProviders());
    applyEmbedding(await window.guanzhao.settings.embeddingConfig());
  };

  const saveProvider = async (apiKey?: string | null) => {
    setSavingProvider(true);
    setProviderMsg("");
    try {
      const view = await window.guanzhao.settings.saveProviderConfig({
        kind: providerDraft.kind,
        endpoint: providerDraft.endpoint,
        model: providerDraft.model,
        contextWindow: Number(providerDraft.contextWindow) || 128000,
        maxTokens: Number(providerDraft.maxTokens) || 0,
        ...(apiKey !== undefined ? { apiKey } : providerKeyInput.trim() ? { apiKey: providerKeyInput.trim() } : {}),
      });
      applyProvider(view);
      setProviderKeyInput("");
      setProviderMsg(apiKey === null ? "API Key 已清除" : "模型配置已保存");
    } catch (err) {
      setProviderMsg(`保存失败：${(err as Error).message}`);
    } finally {
      setSavingProvider(false);
    }
  };

  const testProvider = async () => {
    setProviderMsg("测试中…");
    try {
      const r = await window.guanzhao.settings.testProvider({
        kind: providerDraft.kind,
        endpoint: providerDraft.endpoint,
        model: providerDraft.model,
        ...(providerKeyInput.trim() ? { apiKey: providerKeyInput.trim() } : {}),
      });
      setProviderMsg(`${r.ok ? "✅" : "⚠️"} ${r.message}`);
    } catch (err) {
      setProviderMsg(`测试失败：${(err as Error).message}`);
    }
  };

  const saveToolRounds = async () => {
    setSavingToolRounds(true);
    setToolRoundsMsg("");
    try {
      const rounds = await window.guanzhao.settings.saveMaxToolRounds(
        Number(toolRoundsDraft) || MIN_TOOL_ROUNDS,
      );
      setToolRounds(rounds);
      setToolRoundsDraft(rounds);
      setToolRoundsMsg(`已设置为 ${rounds} 轮`);
    } catch (err) {
      setToolRoundsMsg(`保存失败：${(err as Error).message}`);
    } finally {
      setSavingToolRounds(false);
    }
  };

  const toggleProvider = async (p: ContextProviderInfo) => {
    setProviders(await window.guanzhao.settings.setContextProvider(p.id, !p.enabled));
  };

  const saveEmbedding = async (apiKey?: string | null) => {
    setSavingEmbedding(true);
    setEmbeddingMsg("");
    try {
      const view = await window.guanzhao.settings.saveEmbeddingConfig({
        enabled: embeddingDraft.enabled,
        mode: embeddingDraft.mode,
        endpoint: embeddingDraft.endpoint,
        model: embeddingDraft.model,
        batchSize: Number(embeddingDraft.batchSize) || 32,
        runtimePath: embeddingDraft.runtimePath.trim(),
        modelPath: embeddingDraft.modelPath.trim(),
        manifestPath: embeddingDraft.manifestPath.trim(),
        ...(apiKey !== undefined ? { apiKey } : apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
      });
      applyEmbedding(view);
      setApiKeyInput("");
      setEmbeddingMsg(apiKey === null ? "API Key 已清除" : "配置已保存");
    } catch (err) {
      setEmbeddingMsg(`保存失败：${(err as Error).message}`);
    } finally {
      setSavingEmbedding(false);
    }
  };

  const testEmbedding = async () => {
    setEmbeddingMsg("测试中…");
    const r = await window.guanzhao.settings.testEmbedding({
      mode: embeddingDraft.mode,
      endpoint: embeddingDraft.endpoint,
      model: embeddingDraft.model,
      ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
    });
    setEmbeddingMsg(`${r.ok ? "✅" : "⚠️"} ${r.message}`);
  };

  const rebuildEmbeddings = () => {
    setEmbedding((v) => (v ? { ...v, building: true } : v));
    setEmbeddingMsg("向量构建已启动（后台进行，可继续阅读）…");
    void window.guanzhao.settings
      .rebuildEmbeddings()
      .then(async () => setEmbedding(await window.guanzhao.settings.embeddingConfig()))
      .catch((err) => setEmbeddingMsg(`向量构建失败：${(err as Error).message}`));
  };

  // Poll status while the background vector build runs (leaving drafts untouched so edits aren't disturbed)
  useEffect(() => {
    if (!embedding?.building) return;
    const timer = setInterval(() => {
      void window.guanzhao.settings
        .embeddingConfig()
        .then((v) => setEmbedding(v))
        .catch(() => undefined);
    }, 1500);
    return () => clearInterval(timer);
  }, [embedding?.building]);
  useEffect(() => {
    void refresh();
  }, []);

  useEffect(() => {
    setFontDraft(fonts);
  }, [fonts]);

  // Keep the managed-local runtime status/progress live while this section is open.
  useEffect(() => {
    if (section !== "embedding" || embeddingDraft.mode !== "managed-local") return;
    const timer = setInterval(() => {
      void window.guanzhao.settings
        .embeddingConfig()
        .then((v) => setEmbedding(v))
        .catch(() => undefined);
    }, 1200);
    return () => clearInterval(timer);
  }, [section, embeddingDraft.mode]);

  useEffect(() => {
    let alive = true;
    setSystemFonts(null);
    setFontsError("");
    void listSystemFonts().then(
      (families) => {
        if (alive) setSystemFonts(families);
      },
      (err: Error) => {
        if (!alive) return;
        setSystemFonts([]);
        setFontsError(err.message || "无法读取系统字体列表");
      },
    );
    return () => {
      alive = false;
    };
  }, []);

  const install = async (s: LspServerStatus) => {
    setInstalling(s.command);
    setInstallOutput("");
    const r = await window.guanzhao.settings.installLsp(s.command);
    setInstallOutput(`${r.ok ? "✅ 安装成功" : "⚠️ 安装失败"}\n${r.output}`);
    setInstalling(null);
    await refresh();
  };

  const refreshLsp = async () => {
    setRefreshingLsp(true);
    setInstallOutput("");
    try {
      setPathEnv(await window.guanzhao.settings.pathEnv());
      setLspList(await window.guanzhao.settings.lspStatus());
    } finally {
      setRefreshingLsp(false);
    }
  };

  const applyFontChanges = async (next: FontSettings) => {
    setSavingFonts(true);
    setFontMsg("");
    try {
      await saveFonts(next);
      setFontMsg("字体已应用");
    } catch (err) {
      setFontMsg(`应用失败：${(err as Error).message}`);
    } finally {
      setSavingFonts(false);
    }
  };

  const cleanGroup = (group: FontGroupSettings): FontGroupSettings => ({
    english: group.english.trim(),
    chinese: group.chinese.trim(),
    size: group.size,
  });

  const saveDraftFonts = () =>
    applyFontChanges({
      sidebar: cleanGroup(fontDraft.sidebar),
      editor: cleanGroup(fontDraft.editor),
      chat: cleanGroup(fontDraft.chat),
    });

  const updateFontGroup = (region: FontRegion, next: FontGroupSettings) => {
    setFontDraft((draft) => ({ ...draft, [region]: next }));
  };

  const resetFonts = () => {
    const empty = emptyFontSettings();
    setFontDraft(empty);
    void applyFontChanges(empty);
  };

  // Installed fonts + fonts already in config: fonts missing on this machine stay selectable
  // instead of disappearing.
  const fontNames = new Set(systemFonts ?? []);
  for (const source of [fonts, fontDraft]) {
    for (const group of [source.sidebar, source.editor, source.chat]) {
      if (group.english) fontNames.add(group.english);
      if (group.chinese) fontNames.add(group.chinese);
    }
  }
  const fontOptions = [...fontNames].sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: "base" }),
  );

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="settings-overlay" />
        <Dialog.Content
          className="settings-pane"
          aria-describedby={undefined}
          aria-modal="true"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            contentRef.current?.focus({ preventScroll: true });
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            returnFocusRef.current?.focus({ preventScroll: true });
          }}
        >
          <header className="settings-header">
            <div className="settings-heading-block">
              <Dialog.Title className="settings-title">设置</Dialog.Title>
              <p className="settings-subtitle">外观、语言服务、模型与索引</p>
            </div>
            <Dialog.Close asChild>
              <button type="button" className="settings-close" aria-label="关闭设置">
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  aria-hidden="true"
                >
                  <path d="M4 4l8 8M12 4l-8 8" />
                </svg>
              </button>
            </Dialog.Close>
          </header>

          <div className="settings-body">
            <nav className="settings-nav" aria-label="设置分类">
              {SECTIONS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={section === item.id ? "active" : undefined}
                  aria-current={section === item.id ? "page" : undefined}
                  onClick={() => setSection(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </nav>

            <div className="settings-content" ref={contentRef} tabIndex={-1}>
              {section === "appearance" && (
                <section className="settings-section">
                  <SectionHead
                    title="外观与字体"
                    desc="主题切换立即生效；三个阅读区域可以分别设置字体与字号。"
                  />

                  <Field label="主题" help="默认亮色，切换后记住选择">
                    <div className="segmented" role="group" aria-label="主题">
                      <button
                        type="button"
                        className={theme === "light" ? "active" : undefined}
                        aria-pressed={theme === "light"}
                        onClick={() => void setTheme("light")}
                      >
                        亮色
                      </button>
                      <button
                        type="button"
                        className={theme === "dark" ? "active" : undefined}
                        aria-pressed={theme === "dark"}
                        onClick={() => void setTheme("dark")}
                      >
                        暗色
                      </button>
                    </div>
                  </Field>

                  <Field
                    label="标签栏布局"
                    help="打开文件较多时：单行滚动最省编辑器高度；多行换行可同时看到更多标签"
                  >
                    <div className="segmented" role="group" aria-label="标签栏布局">
                      <button
                        type="button"
                        className={tabLayout === "single" ? "active" : undefined}
                        aria-pressed={tabLayout === "single"}
                        onClick={() => setTabLayout("single")}
                      >
                        单行滚动
                      </button>
                      <button
                        type="button"
                        className={tabLayout === "wrap" ? "active" : undefined}
                        aria-pressed={tabLayout === "wrap"}
                        onClick={() => setTabLayout("wrap")}
                      >
                        多行换行
                      </button>
                    </div>
                  </Field>

                  <div className="font-groups">
                    {(["sidebar", "editor", "chat"] as FontRegion[]).map((region) => (
                      <FontGroupCard
                        key={region}
                        region={region}
                        value={fontDraft[region]}
                        fontOptions={fontOptions}
                        onChange={(next) => updateFontGroup(region, next)}
                      />
                    ))}
                  </div>
                  <p className="settings-help">
                    字体留空时使用该区域的默认字体，字号留空时保留该区域的默认字号；未安装的字体仍会保留在列表中。
                    {systemFonts !== null && ` 已读取 ${systemFonts.length} 个字体家族。`}
                  </p>
                  {fontsError && <p className="settings-help">{fontsError}</p>}

                  <div className="settings-actions-row">
                    <button
                      type="button"
                      className="settings-action primary"
                      disabled={savingFonts}
                      onClick={() => void saveDraftFonts()}
                    >
                      {savingFonts ? "应用中…" : "应用字体"}
                    </button>
                    <button
                      type="button"
                      className="settings-action"
                      disabled={savingFonts}
                      onClick={resetFonts}
                    >
                      恢复系统默认
                    </button>
                  </div>
                  {fontMsg && <p className="settings-message">{fontMsg}</p>}
                </section>
              )}

              {section === "shortcuts" && <ShortcutSettings />}

              {section === "terminal" && <TerminalSection />}

              {section === "lsp" && (
                <section className="settings-section">
                  <SectionHead
                    title="语言服务"
                    desc="悬停、跳转、引用与诊断依赖这些服务；代码大纲与作用域仍由 tree-sitter 提供。"
                  />
                  <div className="lsp-toolbar">
                    <button
                      type="button"
                      className="settings-action"
                      disabled={refreshingLsp || installing !== null}
                      onClick={() => void refreshLsp()}
                    >
                      {refreshingLsp ? "检测中…" : "重新检测"}
                    </button>
                    <div className="lsp-path">
                      <span className="lsp-path-label">当前 PATH</span>
                      <code title={pathEnv || undefined}>
                        {pathEnv || "（未读取到 PATH）"}
                      </code>
                    </div>
                  </div>
                  {lspList.length === 0 ? (
                    <p className="settings-help">正在检测已安装的语言服务…</p>
                  ) : (
                    <div className="lsp-list">
                      {lspList.map((s) => {
                        const status = s.active
                          ? { cls: "ok", text: "运行中" }
                          : s.found
                            ? { cls: "idle", text: "待启动" }
                            : { cls: "warn", text: "未安装" };
                        return (
                          <div key={s.languageId} className="lsp-row">
                            <div className="lsp-main">
                              <span className="lsp-name">{s.displayName}</span>
                              <code className="lsp-command">{s.command}</code>
                            </div>
                            <span className={`status-pill ${status.cls}`}>{status.text}</span>
                            <div className="lsp-action">
                              {!s.found && s.autoInstallable && (
                                <button
                                  type="button"
                                  className="settings-action"
                                  disabled={installing === s.command}
                                  onClick={() => void install(s)}
                                >
                                  {installing === s.command ? "安装中…" : "安装"}
                                </button>
                              )}
                              {!s.found && !s.autoInstallable && (
                                <button
                                  type="button"
                                  className="settings-action subtle"
                                  title={s.installCmd || "请参照官方文档手动安装"}
                                  onClick={() =>
                                    void navigator.clipboard?.writeText(s.installCmd || s.command)
                                  }
                                >
                                  复制命令
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {installOutput && <pre className="settings-output">{installOutput}</pre>}
                  <p className="settings-help">
                    未安装的 server 会静默降级：结构能力由 tree-sitter 提供，悬停 / 跳转 / 引用 /
                    诊断需要对应的 server。
                  </p>
                </section>
              )}

              {section === "model" && (
                <section className="settings-section">
                  <SectionHead
                    title="模型与对话"
                    desc="回答直接调用所选接口（Go 原生流式客户端）；API Key 保存在系统钥匙串。"
                  />

                  <Field id="settings-provider-kind" label="接口类型">
                    <select
                      id="settings-provider-kind"
                      className="settings-input"
                      value={providerDraft.kind}
                      onChange={(e) => setProviderDraft({ ...providerDraft, kind: e.target.value })}
                    >
                      <option value="anthropic">Anthropic Messages API</option>
                      <option value="openai">
                        OpenAI 兼容（OpenAI / Ollama / LM Studio / 网关）
                      </option>
                    </select>
                  </Field>

                  <Field
                    id="settings-provider-endpoint"
                    label="Endpoint"
                    help="留空使用官方地址"
                  >
                    <input
                      id="settings-provider-endpoint"
                      className="settings-input mono"
                      value={providerDraft.endpoint}
                      onChange={(e) =>
                        setProviderDraft({ ...providerDraft, endpoint: e.target.value })
                      }
                      placeholder={
                        providerDraft.kind === "anthropic"
                          ? "https://api.anthropic.com"
                          : "https://api.openai.com/v1"
                      }
                    />
                  </Field>

                  <Field id="settings-provider-model" label="模型">
                    <input
                      id="settings-provider-model"
                      className="settings-input mono"
                      value={providerDraft.model}
                      onChange={(e) =>
                        setProviderDraft({ ...providerDraft, model: e.target.value })
                      }
                      placeholder={
                        providerDraft.kind === "anthropic" ? "claude-sonnet-4-5" : "gpt-4.1-mini"
                      }
                    />
                  </Field>

                  <Field
                    id="settings-provider-window"
                    label="上下文窗口"
                    help="用于提问上下文预算"
                  >
                    <input
                      id="settings-provider-window"
                      className="settings-input narrow"
                      type="number"
                      min={8000}
                      max={2000000}
                      step={1000}
                      value={providerDraft.contextWindow}
                      onChange={(e) =>
                        setProviderDraft({
                          ...providerDraft,
                          contextWindow: Number(e.target.value),
                        })
                      }
                    />
                    <span className="settings-unit">tokens</span>
                  </Field>

                  <Field
                    id="settings-provider-max-tokens"
                    label="最大输出 Token"
                    help="回答被截断时可调大；0 表示默认（Anthropic 8192，OpenAI 由端点决定）"
                  >
                    <input
                      id="settings-provider-max-tokens"
                      className="settings-input narrow"
                      type="number"
                      min={0}
                      max={1000000}
                      step={1000}
                      value={providerDraft.maxTokens}
                      onChange={(e) =>
                        setProviderDraft({
                          ...providerDraft,
                          maxTokens: Number(e.target.value),
                        })
                      }
                    />
                    <span className="settings-unit">tokens</span>
                  </Field>

                  <Field
                    id="settings-provider-key"
                    label="API Key"
                    help={provider?.apiKeySet ? "已保存；留空表示不修改" : "本地 Ollama 等可留空"}
                  >
                    <input
                      id="settings-provider-key"
                      className="settings-input mono"
                      type="password"
                      value={providerKeyInput}
                      onChange={(e) => setProviderKeyInput(e.target.value)}
                      placeholder={provider?.apiKeySet ? "已保存，留空不修改" : "本地 Ollama 可留空"}
                    />
                    <button
                      type="button"
                      className="settings-action subtle"
                      disabled={!provider?.apiKeySet}
                      onClick={() => void saveProvider(null)}
                    >
                      清除
                    </button>
                  </Field>

                  <div className="settings-actions-row">
                    <button
                      type="button"
                      className="settings-action primary"
                      disabled={savingProvider}
                      onClick={() => void saveProvider()}
                    >
                      {savingProvider ? "保存中…" : "保存配置"}
                    </button>
                    <button
                      type="button"
                      className="settings-action"
                      onClick={() => void testProvider()}
                    >
                      测试连接
                    </button>
                    <span className="settings-inline-hint">
                      {provider?.apiKeySet ? "API Key 已保存" : "尚未保存 API Key"}
                    </span>
                  </div>
                  {providerMsg && <p className="settings-message">{providerMsg}</p>}

                  <h4 className="settings-subhead">对话行为</h4>
                  <Field
                    id="settings-tool-rounds"
                    label="工具调用轮次上限"
                    help={`${MIN_TOOL_ROUNDS}–${MAX_TOOL_ROUNDS} 轮，默认 16`}
                  >
                    <input
                      id="settings-tool-rounds"
                      className="settings-input narrow"
                      type="number"
                      min={MIN_TOOL_ROUNDS}
                      max={MAX_TOOL_ROUNDS}
                      step={1}
                      value={toolRoundsDraft}
                      onChange={(e) => setToolRoundsDraft(Number(e.target.value))}
                    />
                    <button
                      type="button"
                      className="settings-action"
                      disabled={savingToolRounds}
                      onClick={() => void saveToolRounds()}
                    >
                      {savingToolRounds ? "保存中…" : "保存轮次"}
                    </button>
                    {toolRounds !== null && (
                      <span className="settings-inline-hint">当前 {toolRounds} 轮</span>
                    )}
                  </Field>
                  {toolRoundsMsg && <p className="settings-message">{toolRoundsMsg}</p>}
                  <p className="settings-help">
                    每轮可包含多个只读工具调用；上下文组装与只读工具（检索 / 大纲 / 精读）由应用自身提供，无需外部 CLI。
                  </p>
                </section>
              )}

              {section === "providers" && (
                <section className="settings-section">
                  <SectionHead
                    title="上下文提供者"
                    desc="提问时按顺序运行启用的 provider；超出预算时从低优先级段落截断并标注省略。"
                  />
                  <div className="provider-list">
                    {providers.map((p) => (
                      <div key={p.id} className="provider-row">
                        <div className="provider-text">
                          <span className="provider-name">{p.displayName}</span>
                          <span className="provider-desc">{p.description}</span>
                        </div>
                        <label className="settings-switch">
                          <input
                            type="checkbox"
                            checked={p.enabled}
                            onChange={() => void toggleProvider(p)}
                            aria-label={`启用 ${p.displayName}`}
                          />
                          <span className="switch" aria-hidden="true" />
                        </label>
                      </div>
                    ))}
                  </div>
                  <p className="settings-help">
                    新增上下文来源 = 实现并注册 ContextProvider，无需修改核心逻辑。
                  </p>
                </section>
              )}

              {section === "embedding" && (
                <EmbeddingSection
                  embedding={embedding}
                  draft={embeddingDraft}
                  onDraftChange={setEmbeddingDraft}
                  apiKeyInput={apiKeyInput}
                  onApiKeyChange={setApiKeyInput}
                  message={embeddingMsg}
                  saving={savingEmbedding}
                  onSave={saveEmbedding}
                  onTest={testEmbedding}
                  onRebuild={rebuildEmbeddings}
                />
              )}

              {section === "deps" && <DepsSection />}

              {section === "diagnostics" && (
                <section className="settings-section">
                  <SectionHead title="诊断与维护" desc="运行环境、代码视图与索引维护。" />

                  <Field label="代码视图">
                    <span
                      className={`status-pill ${
                        monacoStatus.startsWith("failed")
                          ? "warn"
                          : monacoStatus === "ok"
                            ? "ok"
                            : "idle"
                      }`}
                    >
                      {monacoStatus === "ok" ? "Monaco 正常" : monacoStatus || "尚未打开文件"}
                    </span>
                  </Field>

                  <Field label="WebView">
                    <code className="diag-value">{navigator.userAgent}</code>
                  </Field>

                  <Field label="能力">
                    <span className="settings-inline-hint">
                      WebAssembly {typeof WebAssembly === "undefined" ? "否" : "是"} · EditContext{" "}
                      {typeof (window as { EditContext?: unknown }).EditContext === "function"
                        ? "有"
                        : "无"}
                    </span>
                  </Field>

                  <Field label="索引" help="按 mtime 增量构建">
                    <button
                      type="button"
                      className="settings-action"
                      onClick={() => {
                        void window.guanzhao.settings.rebuildIndex();
                        onClose();
                      }}
                    >
                      重建索引
                    </button>
                  </Field>
                </section>
              )}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
