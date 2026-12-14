/** The end of a run: the report asked for if missing, and its status */

import { SKIPPED_BY_USER } from "../../services/llamaServer/rescue";
import { extractToolCalls } from "../../handlers/mcpToolHandler";
import { parseHandoff, stripHandoff } from "../handoff";
import { isChangeRequest } from "../teamRouting";
import type { AgentReport, AgentStatus } from "../types";
import type { RunContext } from "./agentTools";
import {
  endEvent,
  MAX_REFUSALS_AFTER_CHECKPOINT,
  REPORT_REQUEST,
  SHORT_REPORT_REQUEST,
  withoutToolCalls,
} from "./runReport";

/** The agent's report once its tool calls are over, sent to the Team panel */
export async function finishRun(ctx: RunContext): Promise<AgentReport> {
  const { input, deps, spec, handoffId, checkpointAt, work, state } = ctx;
  const { role } = input;
  let reason: string | undefined;
  // Still calling tools: the step limit, a checkpoint it ignored, or Stop
  const unfinished =
    extractToolCalls(state.reply, {
      enableOpenAIToolCalls: true,
      enableXmlToolCalls: true,
    }).length > 0;
  let finalText = state.reply;
  // No HANDOFF block means no report, whether the agent ran out of room
  // or just ended - on a malformed tool call, say. Ask once for it.
  const wroteHandoff = parseHandoff(state.reply).found;
  const needsReport = unfinished || !wroteHandoff;
  if (state.stoppedByUser) {
    reason = deps.isSkipped?.() ? SKIPPED_BY_USER : "the user stopped it";
  } else if (needsReport) {
    if (unfinished || state.checkpointing) {
      reason = state.checkpointing
        ? `its context reached ${Math.round(checkpointAt * 100)}%`
        : `it used all ${spec.maxRounds} steps it is allowed`;
    }
    // Without thought: a reviewer that had already answered thought for
    // 8,192 tokens on this request and never wrote it (2026-10-26)
    finalText = await ctx.chat(REPORT_REQUEST, { thinking: false });
    if (!finalText.trim()) {
      finalText = await ctx.chat(SHORT_REPORT_REQUEST, { thinking: false });
    }
  }

  const parsed = parseHandoff(finalText);
  const finished =
    !unfinished &&
    !state.stoppedByUser &&
    state.refusalsAfterCheckpoint < MAX_REFUSALS_AFTER_CHECKPOINT;
  // What the reader gets: the report, else what the agent said before it
  const summary =
    withoutToolCalls(stripHandoff(finalText)) ||
    (needsReport ? withoutToolCalls(stripHandoff(state.reply)) : "");

  let status: AgentStatus;
  if (!finished) {
    status = "PARTIAL";
  } else if (parsed.found) {
    // A hand-off without a status word after the checkpoint is not "done"
    status = parsed.status ?? (state.checkpointing ? "PARTIAL" : "DONE");
  } else if (summary) {
    status = "DONE";
    reason ??= "it wrote no HANDOFF block, so only its summary is known";
  } else {
    status = "PARTIAL";
    reason ??= "it ended without a report";
  }
  // A coder that misread a path and stopped was filed DONE with "files:
  // none changed", and the orchestrator took the change as made (2026-10-25)
  if (
    status === "DONE" &&
    role === "coder" &&
    isChangeRequest(input.task) &&
    work.commands.length === 0 &&
    ![work, input.continueFrom?.work].some((done) =>
      done?.files.some((file) => file.ok)
    )
  ) {
    status = "PARTIAL";
    reason = [
      reason,
      "it was asked for a change but changed no file. If the change was already in place, tell the user; otherwise give it what it lacked",
    ]
      .filter(Boolean)
      .join("; ");
  }
  if (status === "PARTIAL" && !reason && state.checkpointing) {
    reason = `its context reached ${Math.round(checkpointAt * 100)}%`;
  }
  if (status === "BLOCKED" && !reason) {
    reason = parsed.notes || parsed.next || undefined;
  }
  ctx.store(status, parsed, true);

  const report: AgentReport = {
    role,
    status,
    handoffId,
    summary,
    parsed,
    work,
    steps: state.steps,
    contextPercent: state.lastPercent,
    reason,
    ...(state.steered.length ? { steered: state.steered } : {}),
    ...(state.stoppedByUser && deps.isSkipped?.() ? { skipped: true } : {}),
  };
  ctx.emit(endEvent(report));
  return report;
}
