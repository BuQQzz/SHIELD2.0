/**
 * Picking a task back up
 *
 * A turn can stop before its task is done: the reply came back empty, the
 * request failed, the app was closed or restarted mid-turn, SHIELD paused
 * it. The user then types "continue". The model's history is rebuilt from
 * the saved chat, which shows what was said but not how the turn ended, so
 * the model started over, repeated a finished step, or asked what to do.
 * In one chat a hosted model was told "continue" three times and each time
 * did one or two steps of a six-step plan (2026-11-16).
 *
 * SHIELD knows how the last turn ended from the saved messages. This note
 * says so next to the user's message, names the calls that never ran and
 * the plan's next open step, and tells the model to go on from there.
 */

import type { Message } from "../types/conversation";
import type { Plan } from "../config/plan";
import { extractToolCalls } from "./mcpToolHandler";
import { callTarget } from "./mcpMessageHandler";

/** How the last turn in a saved chat ended */
export type TurnEnd =
  | { kind: "finished" }
  /** The last reply had nothing in it */
  | { kind: "empty" }
  /** Tool results came back and no reply to them was saved */
  | { kind: "results" }
  /** The user's last message has no reply at all */
  | { kind: "unanswered" }
  /** The last reply's calls have no results: they never ran */
  | { kind: "unrun"; calls: string[] }
  /** SHIELD ended the turn with a notice that has a Continue button */
  | { kind: "paused" }
  /** The last reply stopped at its length limit */
  | { kind: "cutoff" };

/** Longest message taken for a request to carry on */
const CARRY_ON_CHARS = 80;

const CARRY_ON =
  /^(?:(?:ok(?:ay)?|yes|yep|yeah|sure|alright|and|so|now|please)[,.!]?\s+)*(?:(?:let'?s|you can|just)\s+)?(?:continue|keep going|keep working|go on|go ahead|carry on|proceed|resume|pick (?:it |this )?(?:back )?up(?: where (?:you|we) left off)?|finish(?: it| up| the (?:job|task|work))?|next(?: step)?)(?:\s+(?:please|working|the (?:work|task|job|plan)|on|with (?:it|the (?:work|task|job|plan))|from (?:there|where (?:you|we) (?:left off|stopped))|where (?:you|we) left off))*[.!]*$/i;

/** Edits between two words, stopping past `max` */
function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(
        row[j]! + 1,
        next[j - 1]! + 1,
        row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
    row = next;
  }
  return row[b.length]!;
}

/**
 * The user asks for the work to go on, and nothing else: "continue",
 * "lets continue", "keep going", "ok go ahead". Typed in a hurry, so a
 * word within two edits of "continue" counts ("conninue", "contiinue").
 */
export function isCarryOn(text: string): boolean {
  const message = text.trim();
  if (message === "" || message.length > CARRY_ON_CHARS) return false;
  const fixed = message
    .split(/\s+/)
    .map((word) => {
      const bare = word.toLowerCase().replace(/[^a-z]/g, "");
      return bare.length >= 6 &&
        bare.length <= 10 &&
        editDistance(bare, "continue", 2) <= 2
        ? word.replace(/[a-z]+/i, "continue")
        : word;
    })
    .join(" ");
  return CARRY_ON.test(fixed);
}

/** "write_file C:\p\a.md": the tool and what it would have acted on */
function describe(call: {
  tool: string;
  arguments: Record<string, unknown>;
}): string {
  const target = callTarget(call as Parameters<typeof callTarget>[0]);
  return target ? `${call.tool} ${target}` : call.tool;
}

/**
 * How the last turn ended, from the chat as saved. `latest` is the message
 * being sent now: the chat may or may not hold it already.
 */
export function turnEnd(messages: Message[], latest?: string): TurnEnd {
  const prior = [...messages];
  const tail = prior.at(-1);
  if (
    latest !== undefined &&
    tail?.role === "user" &&
    !tail.toolResult &&
    tail.content === latest
  ) {
    prior.pop();
  }
  const last = prior.at(-1);
  if (!last) return { kind: "finished" };
  if (last.role === "user") {
    return { kind: last.toolResult ? "results" : "unanswered" };
  }
  if (last.resumable || last.unrunToolCalls?.length) return { kind: "paused" };
  if (last.content.trim() === "") return { kind: "empty" };
  const calls = extractToolCalls(last.content, {
    enableOpenAIToolCalls: true,
    enableXmlToolCalls: true,
  });
  if (calls.length > 0) return { kind: "unrun", calls: calls.map(describe) };
  if (last.truncated) return { kind: "cutoff" };
  return { kind: "finished" };
}

function howItEnded(end: TurnEnd): string {
  switch (end.kind) {
    case "empty":
      return "Your last reply came back empty, so the turn stopped before the task was finished.";
    case "results":
      return "The last turn stopped right after the tool results above came back (the request failed or the app was closed), before you replied to them.";
    case "unanswered":
      return "The user's previous message never got a reply (the request failed or the app was closed).";
    case "unrun":
      return `The tool call(s) in your last reply never ran (the turn stopped first), so nothing they would have done has happened: ${end.calls.join("; ")}. Make them again if they are still needed.`;
    case "paused":
      return "SHIELD paused the last turn before the task was finished.";
    case "cutoff":
      return "Your last reply was cut off at its length limit.";
    case "finished":
      return "";
  }
}

/** The step being worked on, else the first one not started */
function nextOpenStep(plan: Plan | undefined): string | undefined {
  const steps = plan?.steps ?? [];
  return (
    steps.find((s) => s.status === "in_progress") ??
    steps.find((s) => s.status === "pending")
  )?.step;
}

/**
 * The note to send with the user's message, or "". For a request to carry
 * on: how the last turn ended, the plan's next open step, and to go on from
 * there. For any other message after a turn that did not end properly: how
 * it ended, and no more (the message says what to do now).
 */
export function resumeNote(
  messages: Message[],
  userText: string,
  plan?: Plan
): string {
  const end = turnEnd(messages, userText);
  const how = howItEnded(end);
  if (!isCarryOn(userText)) {
    // A pause is already told to the model (unrunToolCallsNote), and a
    // reply cut off has its own Continue
    if (!how || end.kind === "paused" || end.kind === "cutoff") return "";
    return `[SHIELD: note - ${how} Take that into account in your reply to the user's message.]`;
  }
  const step = nextOpenStep(plan);
  if (!how && !step) return "";
  const next = step ? ` The plan's next open step is "${step}".` : "";
  return `[SHIELD: the user is asking you to carry on with the task.${how ? ` ${how}` : ""}${next} Pick up from where the work stopped: make the next tool call now. Do not start over, do not repeat steps that already succeeded, and do not ask the user what to do next. If you are not sure what state a file or folder is in, read or list it first. When every step is done, tell the user what was done.]`;
}
