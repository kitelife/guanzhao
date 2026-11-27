/**
 * Cancellation is normal control flow, not an app failure: Monaco rejects pending async
 * work with `CancellationError` (name/message exactly "Canceled") when a model/editor is
 * swapped or disposed, and LSP/Go calls can be cancelled when a request becomes stale.
 * These rejections must never reach the user-facing error center.
 */
export function isCancellationReason(reason: unknown): boolean {
  if (reason instanceof Error) {
    if (reason.name === "AbortError" || reason.name === "Canceled") return true;
    return isCancellationText(reason.message);
  }
  return isCancellationText(String(reason ?? ""));
}

export function isCancellationText(text: string): boolean {
  const first = text.trim().split("\n")[0]?.trim().toLowerCase() ?? "";
  return (
    first === "canceled" ||
    first === "cancelled" ||
    first === "abort" ||
    first === "aborted" ||
    first === "the operation was aborted" ||
    first === "the operation was aborted." ||
    first === "request canceled" ||
    first === "context canceled" ||
    first.startsWith("lsp canceled")
  );
}
