/** Repeated calls and repeated errors within one turn */

import type { ToolCallRequest } from "../mcpToolHandler";
import type { MCPToolResult } from "@/types/electron";

import { callTarget } from "./callSignature";

/** Answers from memory to one call before the turn is ended */
export const MAX_REPEATS = 3;

/**
 * Fewest new steps (a successful call not made before in this turn) a
 * progress window must have. A research turn finds a new page or search
 * nearly every round; a stuck one goes round the same few.
 */
export const PROGRESS_MIN_STEPS = 3;

/** A repeat of a result this long is not sent again - see below */
const REPEAT_RESEND_LIMIT = 1500;

/** How much of a failed call's error its repeat quotes */
const REPEAT_ERROR_CHARS = 800;

/**
 * What the model is told when it repeats a call from this turn.
 *
 * Resending a large result every time the model repeats a call is what
 * kept an 8k window overflowing, so a long one is only pointed back to. A
 * failed call is never "a result you already have": told that about an
 * edit_file that found no exact match, Qwen3-Coder sent the same call again
 * and then told the user the fix was applied (2026-09-27).
 */
export function repeatNote(
  toolCall: ToolCallRequest,
  result: MCPToolResult,
  formatted: string
): string {
  if (result.blocked) {
    return `This exact call (${toolCall.tool}) was already refused in this turn, so it was not run again: ${result.error ?? ""} Do not send it again.`;
  }
  // The cached report again taught the orchestrator nothing: it sent one
  // delegate call three times after a run that changed nothing (2026-10-25)
  if (result.success && toolCall.tool === "delegate") {
    return `You already gave the ${callTarget(toolCall) ?? "agent"} exactly this task in this turn, and nothing has changed since, so it was not run again: it would end the same way. If that run did not finish the work, delegate again with what the agent lacked (the exact file name, the error it hit, what to do differently), or tell the user what was not done.`;
  }
  if (!result.success) {
    if (result.error?.startsWith("User denied permission")) {
      return `The user already declined this exact call (${toolCall.tool}) in this turn, so it was not asked again. Do not try it again; tell the user it was not done.`;
    }
    const error = (result.error ?? formatted).slice(0, REPEAT_ERROR_CHARS);
    return `This exact call (${toolCall.tool}) already failed in this turn and would fail the same way, so it was not run again. The error was:\n${error}\nChange the call - for edit_file, copy oldText exactly from the file as it is now - or tell the user this change was not made.`;
  }
  return formatted.length > REPEAT_RESEND_LIMIT
    ? `You already made this exact call (${toolCall.tool}) in this turn, so it was not run again and its result is not repeated. Use the result you already have, or answer the user now.`
    : `You already made this exact call in this turn, so it was not run again. Its result is repeated below; use it instead of calling again.\n${formatted}`;
}

/**
 * The failure a command's output ends with - its last lines, timings
 * dropped - when it exited with an error; null when it succeeded
 */
export function failureSignature(output: string): string | null {
  const exit = output.match(/^Exit code (\d+)/m);
  if (!exit || exit[1] === "0") return null;
  const lines = output
    .replace(/\d+(\.\d+)? ?(ms|s)\b/g, "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.slice(-3).join("\n") || null;
}

/** Where a Python traceback points in the project's own code, if it does */
export function tracebackPlace(output: string): string | null {
  const places = [...output.matchAll(/File "([^"]+)", line (\d+)/g)].filter(
    (m) => !/[/\\](lib|site-packages|dist-packages)[/\\]|^<frozen/.test(m[1]!)
  );
  const last = places.at(-1);
  if (!last) return null;
  return `line ${last[2]} of ${last[1]!.split(/[\\/]/).pop()}`;
}

/**
 * The note for a command that ended with the same error as an earlier one
 * in this turn, with no file edited in between. LFM3 1.7B ran its crashing
 * kitplan.py about 20 times in a review, each command slightly different,
 * never editing it; SHIELD's repeat guard only knew identical calls, and a
 * command that exits with an error is not a failed call (2026-11-10).
 */
export function sameErrorNote(output: string, times: number): string {
  const last = output.trim().split("\n").filter(Boolean).at(-1) ?? "";
  const place = tracebackPlace(output);
  return `Note: this is the same error as ${times === 1 ? "an earlier command" : `${times} earlier commands`} in this turn ended with, and no file has been edited since, so running it again will end the same way. The error: ${last.trim().slice(0, 200)}${place ? `, raised at ${place}` : ""}. Read that part of the code and fix it before running anything else.`;
}
