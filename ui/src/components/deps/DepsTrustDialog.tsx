/**
 * Dependency-source trust dialog: shown when a project with an unconfirmed
 * .guanzhao/deps.json is opened. Until confirmed, the project's dependency
 * config stays invisible to the chat tools.
 */
import { useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { depsEvents } from "../../api/bridge";
import type { DepsTrustRequest } from "@guanzhao/protocol";

export function DepsTrustDialog() {
  const [request, setRequest] = useState<DepsTrustRequest | null>(null);
  const [deciding, setDeciding] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    return depsEvents.onTrustRequest((req) => setRequest(req));
  }, []);

  const decide = async (trusted: boolean) => {
    if (!request) return;
    setDeciding(true);
    try {
      await window.guanzhao.settings.trustProjectDeps(request.rootPath, trusted);
    } catch {
      // The project may have been switched; the next open re-asks.
    } finally {
      setDeciding(false);
      setRequest(null);
    }
  };

  if (!request) return null;

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !deciding) setRequest(null);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="settings-overlay" />
        <Dialog.Content
          className="settings-pane deps-trust-pane"
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            contentRef.current?.focus({ preventScroll: true });
          }}
        >
          <div className="settings-content" ref={contentRef} tabIndex={-1}>
            <section className="settings-section">
              <div className="settings-section-head">
                <h3>信任该项目的依赖配置？</h3>
                <p>
                  项目 <code>{request.rootPath}</code> 携带 .guanzhao/deps.json。
                  信任后，AI 将能读取以下目录中的代码（仍拒绝凭据与版本库内部文件）：
                </p>
              </div>
              <ul className="deps-trust-list">
                {request.deps.map((dep) => (
                  <li key={dep.name}>
                    <span className="provider-name">{dep.name}</span>
                    <code className="lsp-command">{dep.path}</code>
                    {!dep.available && <span className="status-pill warn">路径不可用</span>}
                  </li>
                ))}
              </ul>
              <div className="settings-actions-row">
                <button
                  type="button"
                  className="settings-action primary"
                  disabled={deciding}
                  onClick={() => void decide(true)}
                >
                  {deciding ? "处理中…" : "信任"}
                </button>
                <button
                  type="button"
                  className="settings-action"
                  disabled={deciding}
                  onClick={() => void decide(false)}
                >
                  拒绝（本次不启用）
                </button>
              </div>
              <p className="settings-help">
                拒绝后本次会话忽略项目配置；可在设置 → 依赖源中更改决定。该配置文件可能来自他人仓库，请确认路径指向你本机的代码库。
              </p>
            </section>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
