/**
 * History Compaction
 *
 * Clears the bulk out of older tool calls in the model's chat history: the
 * file content an old write_file carried, the file an old read returned.
 * The record of what happened stays - "wrote server.js", "read app.js" - so
 * the model still knows its own steps; if it needs a cleared file again it
 * reads it again.
 *
 * Why: a long agent turn in the Searcher project filled Qwen3-Coder's 32k
 * window, and 96% of it was file contents from earlier steps (14k tokens of
 * whole files written, 16k of files read). The model started repeating
 * itself, confusing files and editing from memory (2026-09-24).
 *
 * Only the model's copy is compacted. The conversation shown and saved in
 * the UI keeps everything.
 */

import { movedNote } from "./compaction/removalNotes.js";

import { compactAssistant, compactResults } from "./compaction/compactCalls.js";

export {
  REMOVED_MARK,
  isRemovalNote,
  stripRemovalNotes,
} from "./compaction/removalNotes.js";
export { compactStaleReads } from "./compaction/staleReads.js";

export interface HistoryEntry {
  role: "user" | "assistant" | "system";
  content: string;
}

/**
 * Compact every entry except the last `keepRecent`, which the model is
 * still working from. Idempotent: cleared results and compacted calls are
 * left alone next time (isCleared), so the history only changes when there
 * is new bulk.
 */
export function compactHistory(
  history: HistoryEntry[],
  keepRecent: number
): { history: HistoryEntry[]; savedChars: number } {
  const cutoff = Math.max(0, history.length - keepRecent);
  let savedChars = 0;

  const compacted = history.map((entry, i) =>
    i >= cutoff || entry.role !== "user"
      ? entry
      : { ...entry, content: compactResults(entry.content) }
  );
  for (let i = 0; i < cutoff; i++) {
    if (history[i]!.role !== "assistant") continue;
    const { content, removed, unfinished } = compactAssistant(
      history[i]!.content
    );
    compacted[i] = { ...history[i]!, content };
    const note = movedNote(removed, unfinished);
    const next = compacted[i + 1];
    if (note && next?.role === "user") {
      compacted[i + 1] = { ...next, content: `${note}\n\n${next.content}` };
    }
  }

  let before = 0;
  let after = 0;
  for (let i = 0; i < history.length; i++) {
    before += history[i]!.content.length;
    after += compacted[i]!.content.length;
  }
  savedChars = before - after;
  // Unchanged entries stay the same objects
  return {
    history: compacted.map((entry, i) =>
      entry.content === history[i]!.content ? history[i]! : entry
    ),
    savedChars,
  };
}

/** Share of the window past which the next request makes room first */
export const COMPACT_AT = 0.6;

/**
 * Once clearing runs, it goes on to this share. Each clearing makes the
 * server re-read everything after the first message it changed (~10 s for
 * 12k tokens at 32K), and clearing only just under COMPACT_AT ran again
 * after the next file read, twice in one turn (2026-09-25).
 */
export const CLEAR_TO = 0.4;

/**
 * Between COMPACT_AT and this share a request still fits beside a full
 * reply, so clearing there is optional: it runs only when it frees at
 * least MIN_CLEAR_SHARE of the window. Each clearing makes the server
 * re-read everything after the first message it changed, and near
 * COMPACT_AT it had freed a few hundred characters at a time, request
 * after request: in growing-project g40 (Bonsai 2 27B, 32K) 18 clearings
 * re-read 174K tokens, ~470 s, some of them freeing 46-105 characters
 * (2026-11-13).
 */
export const MUST_COMPACT_AT = 0.7;

/** Least a clearing between COMPACT_AT and MUST_COMPACT_AT must free */
export const MIN_CLEAR_SHARE = 0.05;
/**
 * The same for a local model, where the re-read is the user's own waiting
 * time. With 5% nearly every clearing ran at ~20K of 32K tokens, though the
 * request still fit up to 0.7, and freed 3-5K for 11-15K read again (35-45 s
 * on an 8 GB card): over half of all reading time in most of Bonsai 2.5
 * MTP's website runs came right after a clearing (17 runs, 2026-12-30).
 */
export const LOCAL_MIN_CLEAR_SHARE = 0.2;

/**
 * The share of the window past which making room is required: the most
 * that still leaves `replyTokens` and a margin, at most MUST_COMPACT_AT.
 * At or below COMPACT_AT (small windows) there is no optional zone.
 */
export function mustCompactAt(
  contextSize: number,
  replyTokens: number
): number {
  if (contextSize <= 0) return COMPACT_AT;
  const fits = (contextSize - replyTokens - 1024) / contextSize;
  return Math.max(COMPACT_AT, Math.min(MUST_COMPACT_AT, fits));
}

/**
 * Whether a clearing that frees `freedChars` is worth its re-read: always
 * past `mustAt`, and below it only when it frees `minShare` of the window.
 */
export function clearingWorthIt(
  lastContextTokens: number,
  nextMessageChars: number,
  contextSize: number,
  mustAt: number,
  freedChars: number,
  minShare = MIN_CLEAR_SHARE
): boolean {
  if (shouldCompact(lastContextTokens, nextMessageChars, contextSize, mustAt)) {
    return true;
  }
  return freedChars / 3 >= contextSize * minShare;
}

/**
 * Whether the next request should compact first: the prompt is estimated
 * to pass `limit` of the window, leaving the rest for the reply.
 */
export function shouldCompact(
  lastContextTokens: number,
  nextMessageChars: number,
  contextSize: number,
  limit = COMPACT_AT
): boolean {
  // ~3 characters per token for code-heavy text
  const estimate = lastContextTokens + nextMessageChars / 3;
  return contextSize > 0 && estimate > contextSize * limit;
}
