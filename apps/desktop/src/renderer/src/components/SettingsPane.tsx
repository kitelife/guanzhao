/**
 * 设置页（M3）：language server 状态/安装引导、pi 配置状态、索引管理。
 */
import { useEffect, useState } from "react";
import type { ContextProviderInfo, LspServerStatus, PiStatus } from "@guanzhao/protocol";
import { useApp } from "../stores";

export function SettingsPane({ onClose }: { onClose: () => void }) {
  const [lspList, setLspList] = useState<LspServerStatus[]>([]);
  const [pi, setPi] = useState<PiStatus | null>(null);
  const [providers, setProviders] = useState<ContextProviderInfo[]>([]);
  const [installing, setInstalling] = useState<string | null>(null);
  const [installOutput, setInstallOutput] = useState("");

  const refresh = async () => {
    setLspList(await window.guanzhao.settings.lspStatus());
    setPi(await window.guanzhao.settings.piStatus());
    setProviders(await window.guanzhao.settings.contextProviders());
  };

  const toggleProvider = async (p: ContextProviderInfo) => {
    setProviders(await window.guanzhao.settings.setContextProvider(p.id, !p.enabled));
  };
  useEffect(() => {
    void refresh();
  }, []);

  const install = async (s: LspServerStatus) => {
    setInstalling(s.command);
    setInstallOutput("");
    const r = await window.guanzhao.settings.installLsp(s.command);
    setInstallOutput(`${r.ok ? "✅ 安装成功" : "⚠️ 安装失败"}\n${r.output}`);
    setInstalling(null);
    await refresh();
  };

  return (
    <div className="settings-overlay" onClick={onClose}>
      <div className="settings-pane" onClick={(e) => e.stopPropagation()}>
        <div className="panel-title">
          设置
          <button className="ghost" onClick={onClose}>
            关闭
          </button>
        </div>

        <section className="settings-section">
          <h3>Language Servers</h3>
          <div className="settings-table">
            {lspList.map((s) => (
              <div key={s.languageId} className="settings-row">
                <span className="settings-name">{s.displayName}</span>
                <code className="settings-cmd">{s.command}</code>
                <span className={s.found ? "sev sev-info" : "sev sev-warning"}>
                  {s.found ? "已安装" : "未安装"}
                </span>
                {s.found ? (
                  <span className="hint">{s.active ? "运行中" : "待启动"}</span>
                ) : s.autoInstallable ? (
                  <button
                    className="ghost"
                    disabled={installing === s.command}
                    onClick={() => void install(s)}
                  >
                    {installing === s.command ? "安装中…" : "安装"}
                  </button>
                ) : (
                  <button
                    className="ghost"
                    onClick={() => void navigator.clipboard?.writeText(s.installCmd || s.command)}
                    title={s.installCmd || "请参照官方文档手动安装"}
                  >
                    复制安装命令
                  </button>
                )}
              </div>
            ))}
          </div>
          {installOutput && <pre className="settings-output">{installOutput}</pre>}
          <p className="hint">
            未安装的 server 会静默降级：代码结构能力（大纲/作用域提问）由 tree-sitter 提供，
            悬停/跳转/引用/诊断需要对应 server。
          </p>
        </section>

        <section className="settings-section">
          <h3>Pi（对话底座）</h3>
          {pi ? (
            <div className="settings-table">
              <div className="settings-row">
                <span className="settings-name">CLI</span>
                <span className={pi.cliAvailable ? "sev sev-info" : "sev sev-warning"}>
                  {pi.cliAvailable ? "可用（内置）" : "缺失"}
                </span>
              </div>
              <div className="settings-row">
                <span className="settings-name">MCP 代码工具</span>
                <span className={pi.mcpConfigured ? "sev sev-info" : "sev sev-warning"}>
                  {pi.mcpConfigured ? "已注册" : "未注册（打开项目后自动注册）"}
                </span>
              </div>
              <div className="settings-row">
                <span className="settings-name">凭证目录</span>
                <code className="settings-cmd">{pi.configDir}</code>
              </div>
            </div>
          ) : (
            <div className="hint">加载中…</div>
          )}
          <p className="hint">
            模型与 API Key 由 pi 管理：在终端运行 <code>pi</code> 并执行 <code>/login</code> 连接订阅或
            API key（或配置 Ollama 等 OpenAI 兼容端点）。密钥保存在 pi 的凭证目录，不经本应用。
          </p>
        </section>

        <section className="settings-section">
          <h3>上下文提供者（ContextProvider）</h3>
          <div className="settings-table">
            {providers.map((p) => (
              <div key={p.id} className="settings-row">
                <label className="settings-toggle">
                  <input
                    type="checkbox"
                    checked={p.enabled}
                    onChange={() => void toggleProvider(p)}
                  />
                  <span className="settings-name">{p.displayName}</span>
                </label>
                <span className="hint provider-desc">{p.description}</span>
              </div>
            ))}
          </div>
          <p className="hint">
            提问时按顺序运行启用的 provider，超预算从低优先级段落截断并标注省略。
            新增上下文来源 = 实现 ContextProvider 并注册，无需改核心逻辑。
          </p>
        </section>

        <section className="settings-section">
          <h3>索引</h3>
          <div className="settings-row">
            <button
              className="ghost"
              onClick={() => {
                void window.guanzhao.settings.rebuildIndex();
                useApp.getState().openWorkspace();
                onClose();
              }}
            >
              重建索引
            </button>
            <span className="hint">按 mtime 增量构建，通常无需手动重建</span>
          </div>
        </section>
      </div>
    </div>
  );
}
