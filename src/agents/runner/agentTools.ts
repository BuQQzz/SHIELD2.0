/** The agent's tool calls within its role's rules, and the turn after each */

import { withSteer } from "../../handlers/steer";
import type { ToolCallRequest } from "../../handlers/mcpToolHandler";
import type { MCPToolResult } from "../../types/electron";
import { DENIED_BY_USER } from "../handoff";
import { checkToolUse, TEAM_NOTE_TOOL_NAME, type RoleSpec } from "../roles";
import type { AgentEvent } from "../events";
import type { AgentStatus, ParsedHandoff, VerifiedWork } from "../types";
import type { AgentRunDeps, AgentRunInput } from "./runTypes";
import {
  describeCall,
  pathOf,
  recordCall,
  resultText,
  shortPath,
  USER_DENIED,
} from "./callRecords";
import { checkpointNotice } from "./runReport";

/** How much of a tool's output the Team panel keeps per step */
const EVENT_TEXT_CHARS = 1200;

/** What changes as a run goes */
export interface RunState {
  steps: number;
  commandsRun: number;
  checkpointing: boolean;
  refusalsAfterCheckpoint: number;
  lastPercent: number;
  reply: string;
  stoppedByUser: boolean;
  /** The user's messages this agent was given while it worked */
  steered: string[];
}

/** A run's parts that its steps share */
export interface RunContext {
  input: AgentRunInput;
  deps: AgentRunDeps;
  spec: RoleSpec;
  handoffId: string;
  sessionId: string;
  checkpointAt: number;
  work: VerifiedWork;
  state: RunState;
  /** Saves the hand-off so far: a run that dies or is stopped can be continued */
  store: (
    status: AgentStatus,
    parsed?: ParsedHandoff,
    finished?: boolean
  ) => void;
  emit: (event: AgentEvent) => void;
  /** A model reply, shown as the agent speaking */
  chat: (message: string, options?: { thinking?: boolean }) => Promise<string>;
}

const refuse = (why: string): MCPToolResult => ({
  success: false,
  // "Not run:" - the tool loop does not remember these as the turn's result
  error: `Not run: ${why}`,
});

/** A call run, or refused by SHIELD's rules for the role */
async function run(
  ctx: RunContext,
  call: ToolCallRequest
): Promise<MCPToolResult> {
  const { deps, spec, handoffId, work, state } = ctx;
  const { role, team } = ctx.input;
  deps.onProgress?.(describeCall(role, call));

  if (call.tool === TEAM_NOTE_TOOL_NAME) {
    const to =
      typeof call.arguments.to === "string" ? call.arguments.to : undefined;
    const kept = team.addNote(
      String(call.arguments.text ?? ""),
      { runId: handoffId, role },
      to
    );
    return kept
      ? {
          success: true,
          data: to ? `Sent to ${to}: ${kept}` : `Noted for the team: ${kept}`,
        }
      : refuse('add_team_note needs "text".');
  }
  if (state.checkpointing) {
    state.refusalsAfterCheckpoint += 1;
    return refuse(
      "your context is nearly full. Stop now and reply with your HANDOFF block."
    );
  }
  const why = checkToolUse(role, call);
  if (why) {
    work.refused.push(
      `${role} ${call.tool}${pathOf(call) ? ` ${shortPath(pathOf(call))}` : ""}`
    );
    return refuse(why);
  }
  if (call.tool === "run_command") {
    if (state.commandsRun >= spec.maxCommands) {
      work.refused.push(
        `${role} run_command (over the limit of ${spec.maxCommands})`
      );
      return refuse(
        `you have run ${spec.maxCommands} commands, the most a ${role} may. Report what you have: write your HANDOFF block now.`
      );
    }
    state.commandsRun += 1;
  }
  const result = await deps.execute(call, { role, runId: handoffId });
  if (!result.success && result.error?.startsWith(USER_DENIED)) {
    work.refused.push(
      `${role} ${call.tool}${pathOf(call) ? ` ${shortPath(pathOf(call))}` : ""} ${DENIED_BY_USER}`
    );
    return result;
  }
  recordCall(work, call, result);
  ctx.store("PARTIAL");
  return result;
}

/** A call run, shown with its result in the Team panel */
export async function executeCall(
  ctx: RunContext,
  call: ToolCallRequest
): Promise<MCPToolResult> {
  const { handoffId, state } = ctx;
  state.steps += 1;
  const callId = `${handoffId}-${state.steps}`;
  ctx.emit({
    type: "tool",
    runId: handoffId,
    callId,
    tool: call.tool,
    target: pathOf(call) || String(call.arguments.command ?? "") || undefined,
  });
  const result = await run(ctx, call);
  const text = resultText(result);
  ctx.emit({
    type: "result",
    runId: handoffId,
    callId,
    ok: result.success,
    // by SHIELD's rules ("Not run: …") or by the user in Ask mode
    refused:
      !result.success &&
      (text.startsWith("Not run:") || text.startsWith(USER_DENIED)),
    text: text.slice(0, EVENT_TEXT_CHARS),
  });
  return result;
}

/**
 * The next turn after tool results: with what the user and teammates sent,
 * the context used and, once it is full enough, the checkpoint
 */
export async function continueTurn(
  ctx: RunContext,
  text: string
): Promise<string> {
  const { deps, handoffId, state } = ctx;
  if (deps.isStopped?.() || deps.isSkipped?.()) {
    state.stoppedByUser = true;
    return state.reply;
  }
  const context = await deps.contextOf(ctx.sessionId);
  // The new result is not counted yet: ~3 characters per token
  const fraction = (context.used + text.length / 3) / context.size;
  state.lastPercent = Math.round(fraction * 100);
  ctx.emit({ type: "context", runId: handoffId, percent: state.lastPercent });
  const notes = deps.takeSteer?.() ?? [];
  state.steered.push(...notes);
  // Teammates working at the same time (parallel.ts) wrote to it
  const inbox = ctx.input.team.takeInbox(handoffId);
  let message = withSteer(
    `${text}${inbox.length ? `\n\nNotes from your teammates:\n${inbox.map((n) => `- ${n}`).join("\n")}` : ""}\n[Context: ${state.lastPercent}% used]`,
    notes
  );
  if (!state.checkpointing && fraction >= ctx.checkpointAt) {
    state.checkpointing = true;
    ctx.emit({
      type: "checkpoint",
      runId: handoffId,
      percent: state.lastPercent,
    });
    message += checkpointNotice(ctx.checkpointAt);
  }
  state.reply = await ctx.chat(message);
  return state.reply;
}
