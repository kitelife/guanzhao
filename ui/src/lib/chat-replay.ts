/**
 * Convert a replayed session transcript (full JSONL or index fallback) into live chat bubbles,
 * so restoring a project's last conversation and resuming a history session share one shape.
 */
import type { SessionReplay } from "@guanzhao/protocol";
import type { ChatMessage } from "../stores/app";
import { anchorFromScopeJson } from "./ask-scope";

/** Tool/system entries have no bubble of their own; their output is folded into the answer. */
export function messagesFromReplay(replay: SessionReplay): ChatMessage[] {
  const messages: ChatMessage[] = [];
  let question: string | undefined;
  let anchor: ChatMessage["anchor"];
  for (const message of replay.messages) {
    if ((message.role !== "user" && message.role !== "assistant") || !message.content.trim()) {
      continue;
    }
    if (message.role === "user") {
      const scope = anchorFromScopeJson(message.scopeJson);
      anchor = scope
        ? {
            path: scope.path,
            startLine: scope.startLine,
            endLine: scope.endLine ?? scope.startLine,
          }
        : undefined;
      question = message.content;
      messages.push({ role: "user", content: message.content, question, anchor });
      continue;
    }
    messages.push({
      role: "assistant",
      content: message.content,
      thinking: message.thinking?.trim() ? message.thinking : undefined,
      question,
      anchor,
      finishedAt: message.timestamp || undefined,
    });
  }
  return messages;
}
