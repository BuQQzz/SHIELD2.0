/**
 * MCP Message Handler Extension
 *
 * Extends message handling to detect and process MCP tool calls
 */

import type { Message } from "../hooks/useLlama";
import type { ToolCallRequest } from "./mcpToolHandler";
import {
  buildActNowPrompt,
  buildEmptyReplyPrompt,
  endsByAnnouncing,
} from "./mcpRetryPolicy";
import { runReminder } from "./runReminder";
import { pagesToFix } from "./toolLoop/pageCheck";
import { PROGRESS_MIN_STEPS } from "./toolLoop/repeatChecks";
import { describeCall } from "./toolLoop/callSignature";
import type { MCPMessageHandlerProps } from "./toolLoop/toolLoopProps";
import { callsInReply } from "./toolLoop/callsInReply";
import { newTurnState, startDelegations } from "./toolLoop/turnState";
import { answerCall } from "./toolLoop/answerCall";
import { resultsPrompt, stopAfterRound } from "./toolLoop/roundEnd";

export type { MCPMessageHandlerProps } from "./toolLoop/toolLoopProps";

export {
  PROGRESS_MIN_STEPS,
  failureSignature,
  sameErrorNote,
  tracebackPlace,
} from "./toolLoop/repeatChecks";

export {
  callSignature,
  callTarget,
  canonicalPath,
  unrunToolCallsNote,
} from "./toolLoop/callSignature";

export { READ_LINES_MAX } from "./toolLoop/runToolCall";
export { finishedPages, withPageCheck } from "./toolLoop/pageCheck";

/**
 * Process AI response for tool calls
 * If tool calls are found, executes them and continues the conversation
 */
export async function processMCPToolCalls(
  assistantMessage: Message,
  props: MCPMessageHandlerProps
): Promise<boolean> {
  const {
    addMessage,
    continueConversation,
    enableHybridParser = true,
    maxToolCallsPerTurn = 5,
    maxToolRounds = 5,
    progressCheckEvery,
    nudgeEachRound = true,
    actNowEachStall = false,
    isStopped,
    remindToRun = false,
    retryEmptyReply = false,
  } = props;

  // A single request usually needs several tool calls in sequence: list a
  // directory, then read the file you found in it. Each continuation can
  // therefore contain another tool call, so keep going until the model
  // answers in plain text (or we hit the round cap).
  let content = assistantMessage.content;
  let handledAnyToolCalls = false;

  const state = newTurnState();

  const callsIn = (text: string): ToolCallRequest[] =>
    callsInReply(text, enableHybridParser);

  // Asked once per turn to make the call it announced (endsByAnnouncing)
  let toldToAct = false;
  let toldToRun = false;

  for (let round = 1; round <= maxToolRounds; round++) {
    if (isStopped?.()) {
      console.log("[MCP] Stopped by the user; ending the turn");
      break;
    }
    const toolCalls = callsIn(content);

    if (toolCalls.length === 0) {
      // Round 1 is the first reply, which handleSend already checks
      if (round > 1 && !toldToAct && endsByAnnouncing(content)) {
        toldToAct = true;
        console.warn("[MCP] Reply announced a step with no call; asked once");
        const again = await continueConversation(
          buildActNowPrompt(actNowEachStall)
        );
        if (typeof again === "string" && again.trim() !== "") {
          content = again;
          round--; // No call ran: the asking takes no round
          continue;
        }
      }
      const pageProblem = isStopped?.()
        ? null
        : await pagesToFix(state.pages, state.notRun);
      if (pageProblem) {
        const again = await continueConversation(pageProblem);
        if (typeof again === "string" && again.trim() !== "") {
          content = again;
          round--; // No call ran: the telling takes no round
          continue;
        }
      }
      if (remindToRun && round > 1 && !toldToRun && state.notRun.size > 0) {
        toldToRun = true;
        console.warn(
          `[MCP] Changed code never ran (${[...state.notRun].join(", ")}); asked once`
        );
        const again = await continueConversation(
          runReminder([...state.notRun])
        );
        if (typeof again === "string" && again.trim() !== "") {
          content = again;
          round--; // No call ran: the asking takes no round
          continue;
        }
      }
      break; // Model replied in plain text - the turn is done
    }

    const cappedToolCalls = toolCalls.slice(
      0,
      Math.max(1, maxToolCallsPerTurn)
    );
    console.log(`[MCP] Round ${round}: detected tool calls:`, toolCalls);
    if (toolCalls.length > cappedToolCalls.length) {
      console.warn(
        `[MCP] Tool calls capped to ${cappedToolCalls.length} for this round`
      );
    }

    const formattedResults: string[] = [];

    const started = startDelegations(cappedToolCalls, state, props);

    // Process each tool call sequentially
    for (const toolCall of cappedToolCalls) {
      if (isStopped?.()) break;
      formattedResults.push(
        await answerCall(toolCall, round, state, started, props)
      );
    }

    handledAnyToolCalls = true;
    if (actNowEachStall) toldToAct = false;

    // Stop may arrive while a permission dialog or tool is awaited. Keep
    // its result in the visible history, but never restart generation.
    if (isStopped?.()) break;

    if (await stopAfterRound(state, props)) break;

    const isFinalRound = round === maxToolRounds;
    let reply = await continueConversation(
      resultsPrompt(formattedResults, isFinalRound, nudgeEachRound)
    );

    // An empty reply ended the turn without a word, and the user had to type
    // "continue". Ask once; if it is still empty, say so
    if (
      retryEmptyReply &&
      typeof reply === "string" &&
      reply.trim() === "" &&
      !isStopped?.()
    ) {
      console.warn("[MCP] Empty reply after the tool results; asked once");
      reply = await continueConversation(buildEmptyReplyPrompt());
      if (typeof reply === "string" && reply.trim() === "" && !isStopped?.()) {
        addMessage({
          id: `${Date.now()}-tool-empty-reply`,
          role: "assistant",
          content:
            "The model sent an empty reply after the last result, twice. Press Continue to carry on.",
          timestamp: new Date(),
          resumable: true,
        });
      }
    }

    if (typeof reply !== "string" || reply.trim() === "") {
      break; // Nothing came back to inspect for follow-up calls
    }

    content = reply;

    if (progressCheckEvery && round % progressCheckEvery === 0) {
      const steps = state.newSteps;
      state.newSteps = 0;
      const unrun = callsIn(reply);
      if (steps < PROGRESS_MIN_STEPS && unrun.length > 0) {
        console.warn(
          `[MCP] ${steps} new step(s) in the last ${progressCheckEvery} rounds; pausing the turn`
        );
        const names = [...new Set(unrun.map((call) => call.tool))].join(", ");
        addMessage({
          id: `${Date.now()}-tool-no-progress`,
          role: "assistant",
          content: `Paused after ${round} rounds of tool calls: the last ${progressCheckEvery} found only ${steps} new result${steps === 1 ? "" : "s"}, so the model may be going in circles. The next step (${names}) was not run. Press Continue to carry on.`,
          timestamp: new Date(),
          unrunToolCalls: unrun.map(describeCall),
          resumable: true,
        });
        break;
      }
    }

    if (isFinalRound) {
      console.warn(
        `[MCP] Reached the ${maxToolRounds}-round tool call limit for this turn`
      );
      // Models often call a tool anyway. Dropping it silently left the chat
      // ending on "Let's start by creating index.html:" with nothing done.
      const unrun = callsIn(reply);
      if (unrun.length > 0) {
        const names = [...new Set(unrun.map((call) => call.tool))].join(", ");
        addMessage({
          id: `${Date.now()}-tool-round-limit`,
          role: "assistant",
          content: `Stopped after ${maxToolRounds} rounds of tool calls, the limit for one message. The next step (${names}) was not run. Press Continue to carry on.`,
          timestamp: new Date(),
          unrunToolCalls: unrun.map(describeCall),
          resumable: true,
        });
      }
    }
  }

  return handledAnyToolCalls;
}
