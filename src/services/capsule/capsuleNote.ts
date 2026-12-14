/** The note the model writes before its oldest turns are removed */

import { stripToolCallMarkup } from "../../handlers/toolCallParsing.js";
import { isToolResultTurn } from "../contextBreakdown.js";
import type { HistoryEntry } from "../historyCompaction.js";
import type { Capsule } from "./types.js";

/**
 * Five short lines. Low, so a model that drifts into its reply instead
 * (it did at 300) is cut off within seconds; at 180 for three lines,
 * Bonsai 2's state line was cut mid-sentence (2026-11-10).
 */
export const NOTE_MAX_TOKENS = 360;

/**
 * A long-task note's checklist line runs long: 3000, so a 14-part task's
 * fits. Local notes (360 tokens) stay well under either
 */
const MAX_NOTE_CHARS = 3000;

/** Model prose in a removed slice worth a new note */
const NOTE_PROSE_CHARS = 1000;

/**
 * Sent after the turns that are about to go, before `nextMessage` is. A
 * fixed three-line form: asked mid-task for "a short note", Qwen3-Coder
 * carried on with its reply instead ("Let me create a detailed
 * explanation... # Complete Network Communication Flow", 2026-09-25). It
 * says what comes next: asked before its tool results were sent, the model
 * wrote "my web search didn't return clear results" - untrue, and then in
 * front of it for the rest of the turn (2026-09-25).
 */
export function noteRequest(
  nextMessage: string,
  remembered: string[] = [],
  longTask = false
): string {
  // A hosted model on a long task: the checklist and what fails now are
  // what it works from after a summary (the plan's item H, 2026-11-23).
  // Local models keep the five lines they were tuned with
  const lines = 5 + (longTask ? 2 : 0) + (remembered.length > 0 ? 1 : 0);
  const next = isToolResultTurn(nextMessage)
    ? "The results of your latest tool calls come right after this note. You have not seen them yet, so do not say what they contain."
    : "The user's next message comes right after this note.";
  return [
    "Pause the task: do not answer the user and do not continue the work.",
    "SHIELD is about to remove the messages above from your context to make room. Your most recent messages stay, and SHIELD keeps a list of the user's requests and of your tool calls.",
    next,
    `Write a note to yourself for carrying on afterwards, as ${LINE_COUNTS[lines]} short lines${longTask ? ", each starting with its label" : ""}:`,
    "State: where the work stands.",
    ...(longTask
      ? [
          "Checklist: every part of the user's request, each marked done or not done.",
          'Failing: tests or commands that fail right now, with their error, or "none".',
        ]
      : []),
    'Decisions: what you decided and why, or "none".',
    'Next: what is still to do, or "nothing".',
    'Offered: ideas or options you suggested to the user that are not built yet, or "none". Keep the ones from your earlier note unless they are built now.',
    'Facts: what you would otherwise have to look up again, such as where the project keeps its data, file and key names, and command names, or "none". Keep the ones from your earlier note that still hold.',
    // SHIELD's memory notes on this project (src/config/memoryNotes.ts):
    // asked here, where the model has the session's work in view and the
    // request reuses the chat's prompt cache, instead of in a request of
    // its own that would push the chat out of the server's one slot
    ...(remembered.length > 0
      ? [
          'Outdated: the numbers of the notes below that what you saw in this work shows are no longer true, or "none". Only ones you saw to be wrong, not ones you did not check.',
          "",
          "SHIELD's notes on this project from earlier sessions:",
          ...remembered.map((text, i) => `${i + 1}. ${text}`),
          "",
        ]
      : []),
    "Plain text only. No headings, no code, no tool calls.",
  ].join("\n");
}

const LINE_COUNTS: Record<number, string> = {
  5: "five",
  6: "six",
  7: "seven",
  8: "eight",
};

/** A hosted model's note: room for its thinking and the longer note */
export const HOSTED_NOTE_MAX_TOKENS = 4000;

/**
 * The model's note: its State / Decisions / Next / Offered / Facts lines
 * when it wrote them, else the text before it drifted into a reply (a
 * heading or a code block). No tool calls, within its size.
 */
export function cleanNote(note: string): string {
  const text = stripToolCallMarkup(note);
  const fields = text.match(
    /^[\s*_-]*(State|Checklist|Failing|Decisions|Next|Offered|Facts)\b[^:\n]*:.*$/gim
  );
  let kept: string;
  if (fields) {
    kept = fields.map((line) => line.replace(/\*\*|__/g, "").trim()).join("\n");
  } else {
    const lines = text.split("\n");
    const drift = lines.findIndex((line) => /^\s*(#|```)/.test(line));
    kept = (drift === -1 ? lines : lines.slice(0, drift)).join("\n").trim();
  }
  return kept.length > MAX_NOTE_CHARS
    ? `${kept.slice(0, MAX_NOTE_CHARS - 1)}…`
    : kept;
}

/**
 * Whether removing `older` needs a new note from the model: it holds a
 * request from the user or a good deal of the model's own reasoning. A
 * slice of plain tool rounds does not - the lists record it and the last
 * note stands. Asking anyway cost a 4-7 s pause every round (2026-09-25).
 * A first capsule always gets one.
 */
export function needsNote(
  older: HistoryEntry[],
  previous: Capsule | null
): boolean {
  if (!previous) return true;
  if (older.some((e) => e.role === "user" && !isToolResultTurn(e.content))) {
    return true;
  }
  const prose = older
    .filter((e) => e.role === "assistant")
    .reduce((n, e) => n + stripToolCallMarkup(e.content).trim().length, 0);
  return prose >= NOTE_PROSE_CHARS;
}
