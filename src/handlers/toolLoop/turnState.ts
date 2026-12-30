/** What one turn of tool calls keeps track of, and the delegations it starts together */

import { inPool } from "../../agents/parallel";
import { isDelegateTool } from "../../agents/delegate";
import type { ToolCallRequest } from "../mcpToolHandler";
import type { MCPToolResult } from "@/types/electron";
import { callSignature } from "./callSignature";
import { newTurnPages, type TurnPages } from "./pageCheck";
import { runToolCall } from "./runToolCall";
import type { MCPMessageHandlerProps } from "./toolLoopProps";

export interface TurnState {
  /**
   * Local models often repeat a call they already made (three identical
   * directory listings in one benchmark run). Within a turn, identical calls
   * are answered from here instead of running - and prompting - again.
   * Any change to the machine clears it, so reading a file again after
   * editing it still re-reads.
   */
  completedCalls: Map<string, MCPToolResult>;
  /**
   * How often each call was answered from there. Past MAX_REPEATS the
   * model is stuck: Gemma sent one mistyped list_directory 20 times in a
   * row, past every "you already made this call" (2026-09-26)
   */
  repeats: Map<string, number>;
  callsSinceChange: number;
  /** How often each call was sent back before running */
  bounces: Map<string, number>;
  stuckOn: ToolCallRequest | null;
  stuckUnreadable: boolean;
  /**
   * For the progress check: successful calls that advanced the turn, and
   * how many new ones there were since the last check.
   */
  succeeded: Set<string>;
  newSteps: number;
  /** Errors commands ended with since the last file edit, and how often */
  failures: Map<string, number>;
  /** Code files changed in this turn and not run since (runReminder.ts) */
  notRun: Set<string>;
  pages: TurnPages;
}

export function newTurnState(): TurnState {
  return {
    completedCalls: new Map(),
    repeats: new Map(),
    callsSinceChange: 0,
    bounces: new Map(),
    stuckOn: null,
    stuckUnreadable: false,
    succeeded: new Set(),
    newSteps: 0,
    failures: new Map(),
    notRun: new Set(),
    pages: newTurnPages(),
  };
}

/**
 * A hosted model's team: this round's delegations start together, each
 * new one once a running one finishes; the loop takes their results in order
 */
export function startDelegations(
  cappedToolCalls: ToolCallRequest[],
  state: TurnState,
  props: MCPMessageHandlerProps
): Map<ToolCallRequest, Promise<MCPToolResult>> {
  const { workspaceFolder, onToolCallDetected, readFile } = props;
  const parallelDelegations = props.parallelDelegations ?? 1;
  const started = new Map<ToolCallRequest, Promise<MCPToolResult>>();
  if (parallelDelegations > 1) {
    const seen = new Set<string>();
    const batch = cappedToolCalls.filter((call) => {
      const signature = callSignature(call, workspaceFolder);
      const fresh =
        isDelegateTool(call.tool) &&
        !call.argumentsError &&
        !state.completedCalls.has(signature) &&
        !seen.has(signature);
      seen.add(signature);
      return fresh;
    });
    if (batch.length > 1) {
      const runs = inPool(
        batch.map(
          (call) => () =>
            runToolCall(call, onToolCallDetected, readFile, state.pages.checked)
        ),
        parallelDelegations
      );
      batch.forEach((call, i) => started.set(call, runs[i]!));
    }
  }
  return started;
}
