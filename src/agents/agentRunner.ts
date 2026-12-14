/**
 * Runs one sub-agent to the end of its task.
 *
 * The agent works in a session of its own (its own history, the shared
 * model), through the same tool loop as the main chat, so every guard that
 * loop has - repeat calls, cut-off calls, result size, untrusted-result
 * envelopes - applies to it too. On top, this adds what a team needs:
 *
 * - a context meter on every result, and a hard checkpoint at 70%, where the
 *   agent must write a hand-off instead of carrying on (history is not
 *   summarised away: that lost detail)
 * - limits per role that SHIELD enforces (roles.ts), and a cap on commands
 * - a record of what the tools actually did, which the report carries next
 *   to the agent's own claims
 * - a hand-off kept from the first step, so a run that dies or is stopped
 *   can still be continued by a fresh agent from facts
 *
 * Everything outside (the model, the tools and their permissions) is
 * injected, so the same code runs in the app and in a headless test.
 */

import { TEAM_LIMITS } from "../handlers/runRules";
import { processMCPToolCalls } from "../handlers/mcpMessageHandler";
import { EMPTY_WORK, handoffNote, parseHandoff } from "./handoff";
import { CHECKPOINT_AT, roleSpec } from "./roles";
import type { AgentEvent } from "./events";
import type { AgentReport, AgentStatus, VerifiedWork } from "./types";
import type { AgentRunDeps, AgentRunInput } from "./runner/runTypes";
import {
  continueTurn,
  executeCall,
  type RunContext,
} from "./runner/agentTools";
import { finishRun } from "./runner/finishRun";
import {
  endEvent,
  failed,
  MAX_REFUSALS_AFTER_CHECKPOINT,
  withoutToolCalls,
} from "./runner/runReport";

export type { AgentRunDeps, AgentRunInput } from "./runner/runTypes";
export { changedChecks } from "./runner/callRecords";
export { briefOf } from "./runner/runReport";

/**
 * The task's file names as full paths in the project folder. Told only "calc.py"
 * and the folder (in its prompt, below the tool list), Bonsai 27B's coder read a
 * name of its own (calcs.py, calculators/calculator.py) in 7 of 12 first calls;
 * with this note, 0 of 12 (the folder alone: 5 of 12; 2026-10-26).
 */
export function namedFilesNote(task: string, folder?: string): string {
  if (!folder) return "";
  const sep = folder.includes("\\") && !folder.includes("/") ? "\\" : "/";
  const base = folder.replace(/[\\/]+$/, "");
  const names = [
    ...task.matchAll(
      /(?<![\w/\\.:~-])((?:[\w-]+[/\\])*[\w-]{2,}\.[A-Za-z][A-Za-z0-9]{0,5})(?![\w/\\-])/g
    ),
  ].map((m) => m[1]!);
  const paths = [...new Set(names)].map(
    (name) => `${base}${sep}${name.replace(/[/\\]/g, sep)}`
  );
  return paths.length
    ? `[Files named in the task, in the project folder: ${paths.join("; ")}]`
    : "";
}

/** The agent's first message: its task, the hand-off it continues, the team's notes */
function seedMessage(
  input: AgentRunInput,
  deps: AgentRunDeps,
  handoffId: string
): string {
  return [
    `TASK:\n${input.task}`,
    namedFilesNote(input.task, deps.workspaceFolder),
    input.continueFrom
      ? handoffNote({
          fromRole: input.continueFrom.role,
          status: input.continueFrom.status,
          parsed: input.continueFrom.parsed,
          work: input.continueFrom.work,
        })
      : "",
    input.team.notesBlock(),
    input.team.teammatesBlock(handoffId),
    "Begin.",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export async function runAgent(
  input: AgentRunInput,
  deps: AgentRunDeps
): Promise<AgentReport> {
  const { role, team } = input;
  const spec = roleSpec(role, TEAM_LIMITS[team.profile].agentScale);
  const checkpointAt = deps.checkpointAt ?? CHECKPOINT_AT;
  const handoffId = team.nextHandoffId();
  const work: VerifiedWork = {
    ...EMPTY_WORK,
    files: [],
    commands: [],
    refused: [],
  };

  // Kept from the first step: a run that dies or is stopped can be continued
  const store = (
    status: AgentStatus,
    parsed = parseHandoff(""),
    finished = false
  ) =>
    team.saveHandoff({
      id: handoffId,
      role,
      task: input.task,
      status,
      finished,
      parsed,
      work,
    });
  store("PARTIAL");

  const emit = (event: AgentEvent) => {
    try {
      deps.onEvent?.(event);
    } catch (error) {
      console.warn("[agents] An event listener failed:", error);
    }
  };
  emit({
    type: "start",
    runId: handoffId,
    role,
    task: input.task,
    ...(input.title ? { title: input.title } : {}),
    continuesFrom: input.continueFrom?.id,
  });
  // Before the seed, so it lists teammates already running; they list it
  team.join(handoffId, role, input.task);

  const seed = seedMessage(input, deps, handoffId);

  let sessionId: string;
  try {
    sessionId = await deps.openSession(
      deps.buildPrompt(spec),
      deps.nativeToolsFor?.(spec) ?? []
    );
  } catch (error) {
    const report = failed(
      input,
      handoffId,
      error instanceof Error ? error.message : String(error)
    );
    team.leave(handoffId);
    emit(endEvent(report));
    return report;
  }
  emit({ type: "session", runId: handoffId, sessionId });

  const ctx: RunContext = {
    input,
    deps,
    spec,
    handoffId,
    sessionId,
    checkpointAt,
    work,
    store,
    emit,
    state: {
      steps: 0,
      commandsRun: 0,
      checkpointing: false,
      refusalsAfterCheckpoint: 0,
      lastPercent: 0,
      reply: "",
      stoppedByUser: false,
      steered: [],
    },
    /** A model reply, shown as the agent speaking (its tool-call markup left out) */
    chat: async (message, options) => {
      const text = await deps.chat(sessionId, message, options);
      const said = withoutToolCalls(text);
      if (said) emit({ type: "reply", runId: handoffId, text: said });
      return text;
    },
  };
  const { state } = ctx;

  try {
    const size = (await deps.contextOf(sessionId)).size;
    state.reply = await ctx.chat(seed);

    await processMCPToolCalls(
      {
        id: `${handoffId}-0`,
        role: "assistant",
        content: state.reply,
        timestamp: new Date(),
      },
      {
        onToolCallDetected: (call) => executeCall(ctx, call),
        addMessage: () => {},
        continueConversation: (text) => continueTurn(ctx, text),
        maxToolRounds: spec.maxRounds,
        maxToolCallsPerTurn: 1,
        maxResultChars: Math.max(2000, Math.floor(size / 2)),
        workspaceFolder: deps.workspaceFolder,
        readFile: deps.readFile,
        isStopped: () =>
          deps.isStopped?.() === true ||
          deps.isSkipped?.() === true ||
          state.refusalsAfterCheckpoint >= MAX_REFUSALS_AFTER_CHECKPOINT,
      }
    );
    if (deps.isStopped?.() || deps.isSkipped?.()) state.stoppedByUser = true;
    return await finishRun(ctx);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    store("PARTIAL");
    const report: AgentReport = {
      ...failed(input, handoffId, `the run broke: ${message}`),
      work,
      steps: state.steps,
      contextPercent: state.lastPercent,
    };
    emit(endEvent(report));
    return report;
  } finally {
    team.leave(handoffId);
    await deps.closeSession(sessionId).catch(() => {});
  }
}
