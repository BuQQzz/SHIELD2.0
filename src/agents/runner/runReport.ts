/** What SHIELD asks of an agent at the end, and what the Team panel shows of it */

import { describeWork, HANDOFF_FORMAT } from "../handoff";
import type { AgentEvent } from "../events";
import type { AgentReport } from "../types";
import type { AgentRunInput } from "./runTypes";

export const checkpointNotice = (at: number) =>
  `\n[SHIELD: your context is ${Math.round(at * 100)}% full. Stop working now. Do not call any more tools. Reply with your HANDOFF block and nothing else.]`;

/** For a thinking model that spent the whole reply on thought and said nothing */
export const SHORT_REPORT_REQUEST = `[SHIELD: your last reply was empty. Do not think at length. Reply with only your HANDOFF block, a few short lines, what you saw under NOTES:\n${HANDOFF_FORMAT}]`;

/**
 * Asked of an agent that stopped without a report: out of room, out of
 * steps, or just ending. A reviewer once ended on a malformed tool call, so
 * with no findings and no hand-off; the orchestrator then told the user the
 * review had confirmed everything was correct. Findings first, so the
 * reader gets what was seen, then the hand-off.
 */
export const REPORT_REQUEST = `[SHIELD: stop here. Do not call any tool. Reply now with only your HANDOFF block, no summary before it. Quote the real output that matters under NOTES (a reviewer lists each problem with file and line, or says "no problems found"). In this format:\n${HANDOFF_FORMAT}]`;

/** After this many refused calls following the checkpoint, the run is ended */
export const MAX_REFUSALS_AFTER_CHECKPOINT = 2;

/** Longest brief kept when it is cut from the report rather than written */
const BRIEF_CHARS = 280;

/**
 * What the Team panel shows first for a finished agent: its own SUMMARY
 * line, else the first paragraph of its report, cut at a sentence. The full
 * report was shown at once and read as a wall of text (2026-11-16).
 */
export function briefOf(report: AgentReport): string | undefined {
  if (report.parsed.brief) return report.parsed.brief;
  const first =
    report.summary
      .trim()
      .split(/\n\s*\n/)[0]
      ?.trim() ?? "";
  if (!first) return undefined;
  if (first.length <= BRIEF_CHARS) return first;
  const cut = first.slice(0, BRIEF_CHARS);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf(".\n"));
  return end > 80 ? cut.slice(0, end + 1) : `${cut.trimEnd()}…`;
}

export function endEvent(report: AgentReport): AgentEvent {
  return {
    type: "end",
    runId: report.handoffId,
    status: report.status,
    // The panel shows the hand-off's lines when the agent wrote no prose
    summary:
      report.summary ||
      [report.parsed.done, report.parsed.notes].filter(Boolean).join("\n"),
    brief: briefOf(report),
    reason: report.reason,
    workLines: describeWork(report.work),
    work: report.work,
    steps: report.steps,
    contextPercent: report.contextPercent,
  };
}

// The server files thinking apart, yet a coder's reply was once a bare
// "</think>", shown in the Team panel as the agent's words (2026-10-26)
export const withoutToolCalls = (text: string) =>
  text
    .replace(/<tool_call>[\s\S]*?(<\/tool_call>|$)/g, "")
    .replace(/<\/?think>/gi, "")
    .trim();

export const failed = (
  input: AgentRunInput,
  handoffId: string,
  reason: string
): AgentReport => ({
  role: input.role,
  status: "FAILED",
  handoffId,
  summary: "",
  parsed: { found: false, done: "", inProgress: "", next: "", notes: "" },
  work: { files: [], commands: [], refused: [] },
  steps: 0,
  contextPercent: 0,
  reason,
});
