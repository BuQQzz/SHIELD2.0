/** The recent part of the history that a summary keeps */

import type { HistoryEntry } from "../historyCompaction.js";

/** Shortened replies in the kept part keep at least this much */
const MIN_REPLY_CHARS = 1500;

/**
 * Where the latest exchange starts: the last user-role entry (the user's
 * message, or the tool results the model is working from). The history's
 * length when there is none.
 */
export function latestExchange(history: HistoryEntry[]): number {
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i]!.role === "user") return i;
  }
  return history.length;
}

/**
 * Where the kept part of the history starts: the most recent entries that
 * fit in `keepChars`, beginning at a user-role entry so that after the
 * system message the roles still alternate. Never after the last user-role
 * entry: the latest exchange is what a follow-up refers to, so it stays
 * even when it alone is over the budget (fitKept then shortens it). Losing
 * it left the model with only a list of topics when asked to "tie it to
 * what we just talked about" (2026-09-25). 0 when nothing older is left to
 * summarise.
 */
export function capsuleCut(history: HistoryEntry[], keepChars: number): number {
  let cut = latestExchange(history);
  let size = history.slice(cut).reduce((n, e) => n + e.content.length, 0);
  for (let i = cut - 1; i >= 0; i--) {
    size += history[i]!.content.length;
    if (size > keepChars) break;
    if (history[i]!.role === "user") cut = i;
  }
  return cut;
}

/**
 * The start and the end of a long reply, with a note of what is left out;
 * `maxChars` includes the note
 */
function shortenReply(content: string, maxChars: number): string {
  const marker = (left: number) =>
    `\n\n[… ${left.toLocaleString("en-US")} characters of this reply left out to make room …]\n\n`;
  // Sized for the longest count it can show
  const room = Math.max(0, maxChars - marker(content.length).length);
  const head = Math.floor(room * 0.7);
  const tail = room - head;
  return (
    content.slice(0, head) +
    marker(content.length - head - tail) +
    content.slice(content.length - tail)
  );
}

/**
 * The kept part within `keepChars` where possible: the longest replies are
 * cut in the middle, down to MIN_REPLY_CHARS. Replies with tool calls stay
 * whole (cutting one would break its markup), and so do the user's turns.
 */
export function fitKept(
  kept: HistoryEntry[],
  keepChars: number
): HistoryEntry[] {
  let over = kept.reduce((n, e) => n + e.content.length, 0) - keepChars;
  if (over <= 0) return kept;

  const out = kept.map((e) => ({ ...e }));
  const longestFirst = out
    .filter((e) => e.role === "assistant" && !e.content.includes("<tool_call>"))
    .sort((a, b) => b.content.length - a.content.length);
  for (const entry of longestFirst) {
    if (over <= 0) break;
    const target = Math.max(MIN_REPLY_CHARS, entry.content.length - over);
    if (target >= entry.content.length) continue;
    const shortened = shortenReply(entry.content, target);
    over -= entry.content.length - shortened.length;
    entry.content = shortened;
  }
  return out;
}
