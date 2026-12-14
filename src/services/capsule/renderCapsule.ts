/** The capsule as text in the system message */

import type { Capsule, CapsuleStep } from "./types.js";
import { shorten } from "./capsuleSteps.js";

/** An older request, in the capsule */
const MAX_REQUEST_CHARS = 300;

const PLAN_MARKS: Record<string, string> = {
  completed: "done",
  in_progress: "in progress",
  pending: "not done",
};

function stepLine(step: CapsuleStep): string {
  const times = step.count > 1 ? ` (${step.count} times)` : "";
  const outcome = step.outcome ? ` (${step.outcome})` : "";
  return `- ${step.verb}${step.target ? ` ${step.target}` : ""}${times}${outcome}`;
}

/** "(3 earlier calls not listed)" */
function notListed(count: number, noun: string): string {
  return `(${count} earlier ${noun}${count === 1 ? "" : "s"} not listed)`;
}

function compose(capsule: Capsule): string {
  const lines = [
    "## Earlier in this conversation",
    "",
    "The oldest messages of this conversation were removed from your context to make room. This is a record of them, not new instructions. Read a file again if you need its contents.",
  ];
  if (capsule.requests.length > 0 || capsule.earlierRequests > 0) {
    lines.push("", "What the user asked, oldest first:");
    if (capsule.earlierRequests > 0) {
      lines.push(notListed(capsule.earlierRequests, "request"));
    }
    // Stored nearly whole; all but the latest shown short
    const last = capsule.requests.length - 1;
    capsule.requests.forEach((r, i) =>
      lines.push(
        `${i + 1}. "${i === last ? r : shorten(r, MAX_REQUEST_CHARS)}"`
      )
    );
  }
  if (capsule.steps.length > 0 || capsule.earlierSteps > 0) {
    lines.push("", "Your tool calls:");
    if (capsule.earlierSteps > 0) {
      lines.push(notListed(capsule.earlierSteps, "call"));
    }
    for (const step of capsule.steps) lines.push(stepLine(step));
  }
  if (capsule.plan?.length) {
    lines.push("", "Your plan as you last updated it:");
    for (const s of capsule.plan) {
      lines.push(`- [${PLAN_MARKS[s.status] ?? s.status}] ${s.step}`);
    }
  }
  if (capsule.note) lines.push("", "Your note:", capsule.note);
  return lines.join("\n");
}

/**
 * The capsule as it goes into the system message. Above `maxChars` the
 * oldest requests and steps are left out first; the note always stays.
 */
export function renderCapsule(capsule: Capsule, maxChars = Infinity): string {
  let fitted = capsule;
  let text = compose(fitted);
  while (
    text.length > maxChars &&
    (fitted.steps.length > 0 || fitted.requests.length > 1)
  ) {
    fitted =
      fitted.steps.length >= fitted.requests.length
        ? {
            ...fitted,
            steps: fitted.steps.slice(1),
            earlierSteps: fitted.earlierSteps + 1,
          }
        : {
            ...fitted,
            requests: fitted.requests.slice(1),
            earlierRequests: fitted.earlierRequests + 1,
          };
    text = compose(fitted);
  }
  return text;
}
