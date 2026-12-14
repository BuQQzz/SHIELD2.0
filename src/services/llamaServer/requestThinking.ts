/** Which thinking is sent back with a request, and the note request */

import { isToolResultTurn } from "../contextBreakdown.js";
import { noteRequest } from "../taskCapsule.js";
import type { ChatMessage } from "../chatTypes.js";
import { nativeHistory, type WireMessage } from "./nativeHistory.js";

/** What launch.ts adds to a thought cut at the budget, not the model's own */
const BUDGET_NOTE =
  /\s*Thinking budget reached\. Act now on what I have worked out\.\s*$/;

/**
 * Thinking sent back within one request, at most (~6K tokens of a 32K
 * window): two thoughts at Bonsai 2's 2,560-token budget (~10K characters
 * each). 12,000 held one, so every round started a new set
 */
export const THINKING_CHARS = 20_000;

/** A reply's thinking as it is kept: without the budget note, trimmed */
export function keptThinking(thinking: string): string {
  return thinking.replace(BUDGET_NOTE, "").trim();
}

/**
 * The turns with thinking kept only on replies since the user's latest
 * message (tool results do not count as one), and from `floor` on. Within
 * a request the model sees what it already worked out; Bonsai 2's template
 * keeps it there ("supports preserving reasoning"). Without it, in g24 step
 * 16 the model started over on what the user meant in each of ~10 rounds,
 * each cut at its 1,536-token budget, and the step timed out (2026-11-11).
 * Older requests' thinking is left out, as the template itself would.
 *
 * What was sent stays as it was until `floor` moves, so the server's prompt
 * cache holds: the provider moves it (thoughtFloor) only when it clears or
 * summarises the history, which makes the server read again from there
 * anyway. Dropping thoughts on their own, a set at a time once 20,000
 * characters filled, broke the cache by itself: in g44 step 17 a 7.6K-token
 * re-read followed a request that cleared nothing (2026-11-14). Keeping the
 * oldest only (7be91de) held the first six thoughts of g26 step 16 for its
 * last 27 rounds, including a first reading the model had moved past; it
 * went "back and forth" and timed out (2026-11-11)
 */
export function withRequestThinking(
  turns: ChatMessage[],
  floor = 0
): ChatMessage[] {
  const keep = keptThoughts(turns, floor);
  return turns.map((turn, i) => {
    if (!turn.reasoning || keep.has(i)) return turn;
    const { reasoning: _dropped, ...rest } = turn;
    return rest;
  });
}

/** The indexes of the replies whose thinking is sent (withRequestThinking) */
function keptThoughts(turns: ChatMessage[], floor: number): Set<number> {
  let start = turns.length;
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i]!;
    if (turn.role === "user" && !isToolResultTurn(turn.content)) {
      start = i;
      break;
    }
  }
  if (start === turns.length) start = 0;
  const keep = new Set<number>();
  for (let i = Math.max(start + 1, floor); i < turns.length; i++) {
    const thought = turns[i]!.reasoning;
    if (!thought || thought.length > THINKING_CHARS) continue;
    // Nor the thought behind a call that failed: kept, its plan outweighed
    // the error. In kt-fix2 Bonsai 2 read a misspelled file name and sent
    // the same read three more times (2026-11-11)
    if (/<error>|already failed in this turn/.test(turns[i + 1]?.content ?? ""))
      continue;
    keep.add(i);
  }
  return keep;
}

/**
 * Where thinking starts being sent once the history is cleared or
 * summarised: the newest thoughts that fit in THINKING_CHARS (~6K tokens
 * of a 32K window, two thoughts at Bonsai 2's 2,560-token budget).
 */
export function thoughtFloorFor(turns: ChatMessage[], floor = 0): number {
  const keep = [...keptThoughts(turns, floor)].sort((a, b) => b - a);
  let total = 0;
  for (const i of keep) {
    total += turns[i]!.reasoning!.length;
    if (total > THINKING_CHARS) return i + 1;
  }
  return floor;
}

/**
 * The note request: the chat's last prompt and reply as they were sent
 * (same system message, tools, native turns and thinking), then the note
 * request. The server then reads only the note request: its saved state
 * from the last reply covers the rest. Two things cost a full read before
 * (g32, all 5 notes, 8-12K tokens and 20-27 s each, 2026-11-11): the note
 * request was sent without the tools, so its prompt differed from the
 * start, and it was sent the history already cleared and cut to the older
 * turns. A matching prefix alone is not enough with Bonsai 2: the server
 * resumes only from a saved state (end of an earlier request), and the cut
 * between older and newer turns is not one; matched to the cut, it re-read
 * 3,450 of 3,823 tokens. The template's thinking-off prompt changes only
 * the end, where the reply starts, as long as the chat's reasoning effort
 * adds no line to the system message (medium, as Bonsai 2's catalog entry
 * sets; xhigh and low do). tool_choice "none": a note, not a tool call.
 */
export function noteBody(
  system: string,
  turns: ChatMessage[],
  nextMessage: string,
  tools: unknown[],
  thoughtFloor = 0,
  remembered: string[] = [],
  longTask = false
): { messages: unknown[]; tools?: unknown[]; tool_choice?: "none" } {
  const kept = withRequestThinking(turns, thoughtFloor);
  const wire = tools.length > 0 ? nativeHistory(kept) : kept;
  return {
    messages: [
      { role: "system", content: system },
      ...wire.map(asWire),
      {
        role: "user",
        content: noteRequest(nextMessage, remembered, longTask),
      },
    ],
    ...(tools.length > 0 ? { tools, tool_choice: "none" as const } : {}),
  };
}

/** A message as the server reads it: thinking as reasoning_content */
export function asWire(
  message: WireMessage
):
  | WireMessage
  | (Omit<WireMessage, "reasoning"> & { reasoning_content: string }) {
  if (!("reasoning" in message) || !message.reasoning) return message;
  const { reasoning, ...rest } = message;
  return { ...rest, reasoning_content: reasoning };
}
