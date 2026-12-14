/**
 * Task Capsule
 *
 * The second way to make room in the model's history, after clearing old
 * tool payloads (historyCompaction). When that is not enough - a long chat
 * that is mostly prose, or many small steps - the oldest turns are replaced
 * by a capsule in the system message: what the user asked and which tools
 * were called, listed exactly by SHIELD, and a short note the model writes
 * about where the work stands (SHIELD_OPTIMIZATION_TOOLING_CONTEXT_DESIGN.md
 * §9, "Task Capsule").
 *
 * The lists are SHIELD's because a model summarising its own history drops
 * and invents file names. The note is the model's because only it knows why
 * it did what it did.
 *
 * Only the model's copy changes. The conversation shown and saved keeps
 * everything, and shows the capsule as a step in the reply that needed it.
 * The reply saves the capsule too, so a restored chat resumes from it
 * instead of summarising again.
 */

import type { HistoryEntry } from "./historyCompaction.js";
import { ProviderBusyError } from "./remote/providerRetry.js";
import type { Capsule } from "./capsule/types.js";
import {
  addStep,
  planFrom,
  requestText,
  stepsFrom,
} from "./capsule/capsuleSteps.js";
import { cleanNote, needsNote } from "./capsule/capsuleNote.js";
import { capsuleCut, fitKept } from "./capsule/keptHistory.js";
import { isToolResultTurn } from "./contextBreakdown.js";

export type { Capsule, CapsuleStep } from "./capsule/types.js";
export { planFrom, requestText, stepsFrom } from "./capsule/capsuleSteps.js";
export {
  cleanNote,
  HOSTED_NOTE_MAX_TOKENS,
  needsNote,
  NOTE_MAX_TOKENS,
  noteRequest,
} from "./capsule/capsuleNote.js";
export { renderCapsule } from "./capsule/renderCapsule.js";
export { capsuleCut, fitKept, latestExchange } from "./capsule/keptHistory.js";
export {
  restoreHistory,
  type SavedCapsule,
  type SavedMessage,
} from "./capsule/restoreHistory.js";

/** Share of the window kept as it is after summarising, at most */
export const KEEP_SHARE = 0.25;

/** Share of the window the capsule may take in the system message */
export const CAPSULE_SHARE = 0.1;

/** Least share of the window a summary keeps whole */
const MIN_KEEP_SHARE = 0.1;

/**
 * Characters of recent history a summary keeps whole: what fits under
 * CLEAR_TO beside the system prompt and the capsule, at most KEEP_SHARE.
 * A flat KEEP_SHARE left Bonsai 2 27B at 24k with ~49% after each summary
 * (a 3.4k-token system prompt, capsule and kept turns), so the next web
 * page passed COMPACT_AT and it summarised every round, each time making
 * the server read the whole prompt again (2026-10-29).
 */
export function keepCharsFor(
  contextSize: number,
  systemPromptChars: number,
  clearTo: number
): number {
  const window = contextSize * 3;
  const room = window * (clearTo - CAPSULE_SHARE) - systemPromptChars;
  return Math.max(window * MIN_KEEP_SHARE, Math.min(window * KEEP_SHARE, room));
}

const MAX_REQUESTS = 12;

const MAX_STEPS = 40;

/**
 * The capsule after `older` is removed from the history: its requests and
 * steps added to what an earlier capsule held, and the new note in place of
 * the old one (the model wrote it with the old capsule in view).
 */
export function addToCapsule(
  previous: Capsule | null,
  older: HistoryEntry[],
  note: string
): Capsule {
  const requests = [
    ...(previous?.requests ?? []),
    ...older
      .filter((e) => e.role === "user" && !isToolResultTurn(e.content))
      .map((e) => requestText(e.content))
      .filter(Boolean),
  ];
  const steps = (previous?.steps ?? []).map((s) => ({ ...s }));
  for (const step of stepsFrom(older)) addStep(steps, step);

  const droppedRequests = Math.max(0, requests.length - MAX_REQUESTS);
  const droppedSteps = Math.max(0, steps.length - MAX_STEPS);
  return {
    requests: requests.slice(droppedRequests),
    earlierRequests: (previous?.earlierRequests ?? 0) + droppedRequests,
    steps: steps.slice(droppedSteps),
    earlierSteps: (previous?.earlierSteps ?? 0) + droppedSteps,
    note: cleanNote(note) || previous?.note || "",
    ...((planFrom(older) ?? previous?.plan)
      ? { plan: planFrom(older) ?? previous?.plan }
      : {}),
  };
}

/**
 * Replace the oldest turns with a capsule, keeping the last `keepChars` of
 * the history - and always the latest exchange, shortened if need be.
 * `writeNote` asks the model for its note on the turns being removed; if it
 * fails the capsule is built without one, since the room is needed either
 * way. An abort is passed on. Null when there is nothing older to
 * summarise.
 */
export async function summariseOldest(
  history: HistoryEntry[],
  previous: Capsule | null,
  keepChars: number,
  writeNote: (older: HistoryEntry[]) => Promise<string>
): Promise<{ history: HistoryEntry[]; capsule: Capsule } | null> {
  const cut = capsuleCut(history, keepChars);
  if (cut === 0) return null;

  const older = history.slice(0, cut);
  let note = "";
  try {
    if (needsNote(older, previous)) note = await writeNote(older);
  } catch (error) {
    // Stop was pressed: fetch throws a DOMException, not always an Error
    if ((error as { name?: unknown } | null)?.name === "AbortError") {
      throw error;
    }
    // A busy hosted provider: the request waits and goes again whole, so
    // the note is written then rather than lost (providerRetry.ts)
    if (error instanceof ProviderBusyError) throw error;
    console.warn("[TaskCapsule] No note from the model:", error);
  }
  return {
    history: fitKept(history.slice(cut), keepChars),
    capsule: addToCapsule(previous, older, note),
  };
}
