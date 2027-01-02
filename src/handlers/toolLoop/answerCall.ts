/** Answering one tool call: run it, or answer it from this turn, and record what it did */

import type { Message } from "../../hooks/useLlama";
import {
  formatToolResult,
  resultPayload,
  type ToolCallRequest,
} from "../mcpToolHandler";
import {
  COPIED_NOTE_ERROR_PREFIX,
  CUT_OFF_ERROR_PREFIX,
  UNREADABLE_ERROR_PREFIX,
} from "../toolCallParsing";
import type { MCPToolResult } from "@/types/electron";
import { isMutatingTool } from "../../config/toolClassification";
import { RUN_COMMAND_TOOL_NAME } from "../../config/commandSafety";
import { changedCodeFile, filesRun } from "../runReminder";
import {
  MAX_REPEATS,
  failureSignature,
  repeatNote,
  sameErrorNote,
} from "./repeatChecks";
import { FILE_EDIT_TOOLS, callSignature, callTarget } from "./callSignature";
import { notePageCall } from "./pageCheck";
import { runToolCall } from "./runToolCall";
import type { MCPMessageHandlerProps } from "./toolLoopProps";

import type { TurnState } from "./turnState";

/**
 * Runs one call (or answers it from this turn), updates the turn's state,
 * shows its result in the chat and returns the result as the model gets it
 */
export async function answerCall(
  toolCall: ToolCallRequest,
  round: number,
  state: TurnState,
  started: Map<ToolCallRequest, Promise<MCPToolResult>>,
  props: MCPMessageHandlerProps
): Promise<string> {
  const {
    onToolCallDetected,
    addMessage,
    workspaceFolder,
    maxResultChars,
    readFile,
  } = props;
  const signature = callSignature(toolCall, workspaceFolder);
  const previous = state.completedCalls.get(signature);
  let result: MCPToolResult;

  if (toolCall.argumentsError) {
    // Never run a call whose arguments we could not read: the tool
    // would only report a missing parameter and the model would retry
    // the same malformed call.
    result = {
      success: false,
      error: [
        CUT_OFF_ERROR_PREFIX,
        UNREADABLE_ERROR_PREFIX,
        COPIED_NOTE_ERROR_PREFIX,
      ].some((prefix) => toolCall.argumentsError?.startsWith(prefix))
        ? toolCall.argumentsError
        : `${toolCall.argumentsError} The call was not run. Send it again with the arguments as a valid JSON object, escaping line breaks inside strings as \\n.`,
    };
    // The same unreadable call again and again (an orchestrator sent one
    // eleven times, 2026-10-22): give up after MAX_REPEATS, not the round cap
    const badKey = `unreadable:${toolCall.tool}:${toolCall.argumentsError}`;
    const count = (state.bounces.get(badKey) ?? 0) + 1;
    state.bounces.set(badKey, count);
    if (count >= MAX_REPEATS) {
      state.stuckOn = toolCall;
      state.stuckUnreadable = true;
    }
  } else if (previous) {
    console.log(`[MCP] Repeated call answered from this turn: ${signature}`);
    result = previous;
    const count = (state.repeats.get(signature) ?? 0) + 1;
    state.repeats.set(signature, count);
    if (count >= MAX_REPEATS) state.stuckOn = toolCall;
  } else {
    result = await (started.get(toolCall) ??
      runToolCall(toolCall, onToolCallDetected, readFile, state.pages.checked));
    const args = (toolCall.arguments ?? {}) as Record<string, unknown>;
    const madeProgress =
      result.success &&
      !(toolCall.tool === "edit_file" && result.changed === false);
    const changedFile = changedCodeFile(toolCall.tool, args, madeProgress);
    if (changedFile) state.notRun.add(changedFile);
    notePageCall(state.pages, toolCall, madeProgress);
    if (
      toolCall.tool === RUN_COMMAND_TOOL_NAME &&
      typeof args.command === "string" &&
      !result.blocked &&
      !/^Not run: /.test(result.error ?? "")
    ) {
      for (const file of filesRun(args.command, state.notRun))
        state.notRun.delete(file);
    }
    if (FILE_EDIT_TOOLS.has(toolCall.tool) && madeProgress)
      state.failures.clear();
    if (toolCall.tool === RUN_COMMAND_TOOL_NAME && result.success) {
      const output = resultPayload(result.data);
      const failure = failureSignature(output);
      if (failure) {
        const times = state.failures.get(failure) ?? 0;
        state.failures.set(failure, times + 1);
        if (times > 0) {
          result = {
            ...result,
            data: `${output}\n\n${sameErrorNote(output, times)}`,
          };
        }
      }
    }
    // delegate counts as read-only, but its agent may have changed files:
    // a tester sent the same task after a fix must run again. The run
    // itself is kept, so the same task right after it is not redone.
    if (result.changed) state.completedCalls.clear();
    // A call sent back before it ran ("Not run: ...") is not remembered:
    // a rewrite sent back once must go through when sent again. The same
    // call sent back again and again still ends the turn.
    if (/^Not run: /.test(result.error ?? "")) {
      const count = (state.bounces.get(signature) ?? 0) + 1;
      state.bounces.set(signature, count);
      if (count >= MAX_REPEATS) state.stuckOn = toolCall;
    } else {
      state.completedCalls.set(signature, result);
    }
    if (madeProgress && !state.succeeded.has(signature)) {
      state.succeeded.add(signature);
      state.newSteps++;
    }
    // Unknown tools count as mutating here too - clearing is the safe side.
    // A command stopped or timed out may still have changed files.
    const changedSomething =
      madeProgress ||
      (toolCall.tool === RUN_COMMAND_TOOL_NAME &&
        !result.blocked &&
        !/^Not run: /.test(result.error ?? ""));
    if (changedSomething && isMutatingTool({ name: toolCall.tool })) {
      state.completedCalls.clear();
    }
  }

  state.callsSinceChange =
    FILE_EDIT_TOOLS.has(toolCall.tool) && result.success
      ? 0
      : state.callsSinceChange + 1;
  const formatted = formatToolResult(toolCall, result, maxResultChars);
  const toolResultFormatted =
    previous && !toolCall.argumentsError
      ? repeatNote(toolCall, result, formatted)
      : formatted;
  const toolResultMessage: Message = {
    id: `${Date.now()}-tool-result-${round}-${toolCall.tool}`,
    // The chat template expects tool output on the user turn, but the UI
    // must not present it as something the user typed.
    role: "user",
    content: toolResultFormatted,
    timestamp: new Date(),
    toolResult: {
      tool: toolCall.tool,
      serverName: toolCall.serverName,
      success: result.success,
      blocked: result.blocked,
      target: callTarget(toolCall),
    },
  };

  addMessage(toolResultMessage);
  return toolResultFormatted;
}
