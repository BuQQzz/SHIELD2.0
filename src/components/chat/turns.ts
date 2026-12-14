/**
 * Turns
 *
 * The stored conversation is a flat list: user message, assistant text, tool
 * result, assistant text, tool result... Shown that way, every step of one
 * reply got its own "SHIELD Assistant" header and a boxed tool row, so a
 * single request read as a dozen separate messages. Here the list becomes
 * turns - what the user said, then everything SHIELD did in reply - and runs
 * of tool calls inside a reply become one collapsible group.
 */

import type { Message } from "@/types/conversation";
import { stripToolCallMarkup } from "@/handlers/toolCallParsing";

export {
  baseName,
  groupLabel,
  shortCommand,
  shortUrl,
  stepLabel,
  workLabel,
} from "./turnLabels";
export { diffStat, resultBody, stepDetail } from "./stepDetail";
export { conversationCost, turnStats } from "./turnStats";
export type { TurnStats } from "./turnStats";

/** One step of a stretch of work */
export type WorkItem =
  /** What the model said on its way to a tool call */
  | { kind: "narration"; message: Message }
  | { kind: "tool"; message: Message }
  /** Older turns were summarised to make room before this message */
  | { kind: "summary"; message: Message };

export type TurnPart =
  | { kind: "text"; message: Message }
  /**
   * Tool steps, summaries and the short lines the model wrote between
   * them, shown as one collapsible block
   */
  | { kind: "work"; items: WorkItem[] }
  /** What the user sent while the reply ran (steer) */
  | { kind: "steer"; message: Message };

export type Turn =
  | { kind: "user"; message: Message }
  | { kind: "assistant"; id: string; messages: Message[]; parts: TurnPart[] };

/**
 * A reply that was nothing but a tool call, followed by that call's result.
 * It shows nothing, so it must not split a run of steps: "Created folder
 * controllers" and "Created folder routes" stayed two lines instead of
 * "Created 2 folders" (2026-09-24).
 */
function isBareCall(message: Message, next: Message | undefined): boolean {
  return (
    message.role === "assistant" &&
    !message.thinking &&
    Boolean(next?.toolResult) &&
    stripToolCallMarkup(message.content).trim() === ""
  );
}

/** Longer text on the way to a tool call stays in view */
const NARRATION_MAX_CHARS = 400;

/**
 * A reply that calls a tool and says little else: "I'll continue examining
 * the remaining files." One of those per round, each splitting the steps,
 * buried a repo review under a wall of lines (2026-09-25).
 */
function isNarration(message: Message): boolean {
  if (message.role !== "assistant" || message.thinking || message.truncated) {
    return false;
  }
  const text = stripToolCallMarkup(message.content);
  return text !== message.content && text.trim().length <= NARRATION_MAX_CHARS;
}

/**
 * Tool steps, summaries and the narration between them run together into
 * one stretch of work; a real reply ends it. A summary comes first, even on
 * a reply that shows nothing else: it happened before the reply was written.
 */
function toParts(messages: Message[]): TurnPart[] {
  const parts: TurnPart[] = [];
  const work = (item: WorkItem) => {
    const last = parts.at(-1);
    if (last?.kind === "work") last.items.push(item);
    else parts.push({ kind: "work", items: [item] });
  };
  for (const [i, message] of messages.entries()) {
    if (message.steer) {
      parts.push({ kind: "steer", message });
      continue;
    }
    if (message.summary) work({ kind: "summary", message });
    if (isBareCall(message, messages[i + 1])) continue;
    if (message.toolResult) work({ kind: "tool", message });
    else if (isNarration(message)) work({ kind: "narration", message });
    else parts.push({ kind: "text", message });
  }
  return parts;
}

export function groupIntoTurns(messages: Message[]): Turn[] {
  const turns: Turn[] = [];
  let reply: Message[] = [];

  const flush = () => {
    if (reply.length === 0) return;
    turns.push({
      kind: "assistant",
      id: reply[0]!.id,
      messages: reply,
      parts: toParts(reply),
    });
    reply = [];
  };

  for (const message of messages) {
    // Tool results are stored on the user role (the chat template wants
    // them there), but they belong to the reply
    // as is steer, sent while the reply ran
    if (message.role === "user" && !message.toolResult && !message.steer) {
      flush();
      turns.push({ kind: "user", message });
    } else {
      reply.push(message);
    }
  }
  flush();
  return turns;
}
