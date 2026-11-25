import { formatBytes, Field, SectionHead } from "./primitives";
import type { EmbeddingConfigView } from "@guanzhao/protocol";

export interface EmbeddingDraft {
  enabled: boolean;
  mode: string;
  endpoint: string;
  model: string;
  batchSize: number;
  runtimePath: string;
  modelPath: string;
  manifestPath: string;
}

export function EmbeddingSection({
  embedding,
  draft,
  onDraftChange,
  apiKeyInput,
  onApiKeyChange,
  message,
  saving,
  onSave,
  onTest,
  onRebuild,
}: {
  embedding: EmbeddingConfigView | null;
  draft: EmbeddingDraft;
  onDraftChange: (draft: EmbeddingDraft) => void;
  apiKeyInput: string;
  onApiKeyChange: (value: string) => void;
  message: string;
  saving: boolean;
  onSave: (apiKey?: string | null) => void;
  onTest: () => void;
  onRebuild: () => void;
}) {
  const runtimeState = embedding?.runtimeState ?? "idle";
  const runtimePill = runtimeState === "ready" ? "ok" : runtimeState === "failed" ? "warn" : "idle";
  const runtimeLabel =
    runtimeState === "installing"
      ? "正在下载 / 安装组件…"
      : runtimeState === "starting"
        ? "正在启动本地服务…"
        : runtimeState === "ready"
          ? "本地服务已就绪"
          : runtimeState === "failed"
            ? "启动失败"
            : "未启动";
  const runtimeDownloaded = embedding?.runtimeDownloaded ?? 0;
  const runtimeTotal = embedding?.runtimeTotal ?? 0;
  const progressKnown = runtimeTotal > 0;
  const progressPct = progressKnown
    ? Math.min(100, Math.round((runtimeDownloaded / runtimeTotal) * 100))
    : 0;
  const showProgress = runtimeState === "installing";

  return (
    <section className="settings-section">
<SectionHead
                    title="语义检索"
                    desc="本地托管模式按需下载并启动 llama.cpp 服务（Qwen3-Embedding-0.6B）；远端模式使用兼容 OpenAI Embeddings 的端点。"
                  />

                  <Field label="语义检索" help="关闭时仅使用 FTS5 + 符号名检索">
                    <label className="settings-switch">
                      <input
                        type="checkbox"
                        checked={draft.enabled}
                        onChange={(e) =>
                          onDraftChange({ ...draft, enabled: e.target.checked })
                        }
                        aria-label="启用语义检索"
                      />
                      <span className="switch" aria-hidden="true" />
                      <span className="switch-text">
                        {draft.enabled ? "已启用" : "已关闭"}
                      </span>
                    </label>
                  </Field>

                  <Field label="向量来源" help="本地托管离线可用；远端复用已有服务">
                    <div className="segmented" role="group" aria-label="向量来源">
                      <button
                        type="button"
                        className={
                          draft.mode === "managed-local" ? "active" : undefined
                        }
                        aria-pressed={draft.mode === "managed-local"}
                        onClick={() =>
                          onDraftChange({ ...draft, mode: "managed-local" })
                        }
                      >
                        本地托管
                      </button>
                      <button
                        type="button"
                        className={draft.mode === "remote" ? "active" : undefined}
                        aria-pressed={draft.mode === "remote"}
                        onClick={() => onDraftChange({ ...draft, mode: "remote" })}
                      >
                        远端端点
                      </button>
                    </div>
                  </Field>

                  {draft.mode === "managed-local" ? (
                    <>
                      <Field label="运行时状态">
                        <span className={`status-pill ${runtimePill}`}>{runtimeLabel}</span>
                      </Field>

                      <Field label="模型" help="按 Matryoshka 截断至 512 维后入库">
                        <code className="diag-value">
                          {embedding?.model || "qwen3-embedding-0.6b@512"}
                        </code>
                      </Field>

                      <Field
                        label="运行时文件"
                        help="已安装的 llama-server；与模型文件同时填写可跳过下载"
                      >
                        <input
                          className="settings-input mono"
                          value={draft.runtimePath}
                          onChange={(e) =>
                            onDraftChange({ ...draft, runtimePath: e.target.value })
                          }
                          placeholder="/opt/homebrew/bin/llama-server"
                        />
                      </Field>

                      <Field label="模型文件" help="GGUF 文件；与运行时文件同时填写">
                        <input
                          className="settings-input mono"
                          value={draft.modelPath}
                          onChange={(e) =>
                            onDraftChange({ ...draft, modelPath: e.target.value })
                          }
                          placeholder="/path/to/Qwen3-Embedding-0.6B-Q8_0.gguf"
                        />
                      </Field>

                      <Field label="Manifest" help="可选；留空使用组件目录下的 manifest.json">
                        <input
                          className="settings-input mono"
                          value={draft.manifestPath}
                          onChange={(e) =>
                            onDraftChange({ ...draft, manifestPath: e.target.value })
                          }
                          placeholder="~/Library/Application Support/…/manifest.json"
                        />
                      </Field>

                      {showProgress && (
                        <Field label="下载进度">
                          <div
                            className={`embed-progress${progressKnown ? "" : " indeterminate"}`}
                            role="progressbar"
                            aria-label="组件下载进度"
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={progressKnown ? progressPct : undefined}
                          >
                            <span
                              style={progressKnown ? { width: `${progressPct}%` } : undefined}
                            />
                          </div>
                          <span className="settings-inline-hint">
                            {formatBytes(runtimeDownloaded)}
                            {progressKnown ? ` / ${formatBytes(runtimeTotal)}` : ""}
                          </span>
                        </Field>
                      )}

                      {embedding?.runtimeMessage && (
                        <p className="settings-message">{embedding.runtimeMessage}</p>
                      )}

                      <p className="settings-help">
                        留空路径时，按 manifest.json 下载约 640MB（Q8_0）组件到应用数据目录；也可填写本机已有的
                        llama-server 与 GGUF（两者需同时填写）。保存后自动启动，空闲 4
                        分钟停止，失败时回退词法检索。修改路径后请先保存再测试。
                      </p>
                    </>
                  ) : (
                    <>
                      <Field id="settings-embedding-endpoint" label="Endpoint">
                        <input
                          id="settings-embedding-endpoint"
                          className="settings-input mono"
                          value={draft.endpoint}
                          onChange={(e) =>
                            onDraftChange({ ...draft, endpoint: e.target.value })
                          }
                          placeholder="http://localhost:11434/v1"
                        />
                      </Field>

                      <Field id="settings-embedding-model" label="模型">
                        <input
                          id="settings-embedding-model"
                          className="settings-input mono"
                          value={draft.model}
                          onChange={(e) =>
                            onDraftChange({ ...draft, model: e.target.value })
                          }
                          placeholder="nomic-embed-text"
                        />
                      </Field>

                      <Field
                        id="settings-embedding-key"
                        label="API Key"
                        help={
                          embedding?.apiKeySet ? "已保存；留空表示不修改" : "可选，OpenAI 等需填写"
                        }
                      >
                        <input
                          id="settings-embedding-key"
                          className="settings-input mono"
                          type="password"
                          value={apiKeyInput}
                          onChange={(e) => onApiKeyChange(e.target.value)}
                          placeholder={
                            embedding?.apiKeySet ? "已保存，留空不修改" : "可选（OpenAI 等需填写）"
                          }
                        />
                        <button
                          type="button"
                          className="settings-action subtle"
                          disabled={!embedding?.apiKeySet}
                          onClick={() => void onSave(null)}
                        >
                          清除
                        </button>
                      </Field>
                    </>
                  )}

                  <Field id="settings-embedding-batch" label="批大小" help="每次请求的文本条数">
                    <input
                      id="settings-embedding-batch"
                      className="settings-input narrow"
                      type="number"
                      min={1}
                      max={128}
                      value={draft.batchSize}
                      onChange={(e) =>
                        onDraftChange({
                          ...draft,
                          batchSize: Number(e.target.value),
                        })
                      }
                    />
                  </Field>

                  <div className="settings-actions-row">
                    <button
                      type="button"
                      className="settings-action primary"
                      disabled={saving}
                      onClick={() => void onSave()}
                    >
                      {saving ? "保存中…" : "保存配置"}
                    </button>
                    <button
                      type="button"
                      className="settings-action"
                      onClick={() => void onTest()}
                    >
                      测试连接
                    </button>
                    <button
                      type="button"
                      className="settings-action"
                      disabled={!embedding?.enabled || embedding?.building}
                      onClick={onRebuild}
                    >
                      {embedding?.building ? "向量构建中…" : "重建向量索引"}
                    </button>
                    <span className="settings-inline-hint">
                      向量 {embedding?.indexedChunks ?? 0}/{embedding?.totalChunks ?? 0}
                    </span>
                  </div>
                  {message && <p className="settings-message">{message}</p>}
                  <p className="settings-help">
                    服务不可用时自动降级为纯词法检索；API Key 经系统钥匙串保存（不可用时退化为
                    0600 权限文件）。
                  </p>
    </section>
  );
}
