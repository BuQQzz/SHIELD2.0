/** What the tool loop needs from the app */

import type { Message } from "../../hooks/useLlama";
import type { ToolCallRequest } from "../mcpToolHandler";
import type { MCPToolResult } from "@/types/electron";

export interface MCPMessageHandlerProps {
  onToolCallDetected: (toolCall: ToolCallRequest) => Promise<MCPToolResult>;
  addMessage: (message: Message) => void;
  /**
   * Feeds tool results back to the model. Returns the model's reply so the
   * caller can check it for follow-up tool calls.
   */
  continueConversation: (
    content: string
  ) => Promise<string | void> | string | void;
  enableHybridParser?: boolean;
  maxToolCallsPerTurn?: number;
  /**
   * Delegations of one round that may run at the same time: above 1 for a
   * hosted model's team (agents/parallel.ts). Results still come back in
   * the order the calls were made.
   */
  parallelDelegations?: number;
  /** How many tool -> result -> tool cycles to allow in one turn */
  maxToolRounds?: number;
  /**
   * Every this many rounds, end the turn unless those rounds made progress
   * (PROGRESS_MIN_STEPS new steps). With maxToolRounds Infinity, a turn
   * that keeps finding new things runs as long as it needs.
   */
  progressCheckEvery?: number;
  /**
   * After each round's results, add "answer now unless you need another
   * tool" and "explain any failure". Off for cloud models (runRules.ts).
   */
  nudgeEachRound?: boolean;
  /**
   * Asked when the model sends the same call a third time: true lets it
   * run again, false ends the turn. Without it the turn ends (local
   * models); cloud models ask (runRules.ts askOnRepeat).
   */
  confirmRepeat?: (call: string) => Promise<boolean>;
  /**
   * Before each next round: false when the user stopped the task at its
   * spend limit (store/turnAskStore.ts spendCheck). Cloud models only.
   */
  checkSpend?: () => Promise<boolean>;
  /**
   * Before each next round, with the calls made since the last file
   * change: false when the user stopped a model that kept working without
   * changing anything (store/turnAskStore.ts idleCheck). Cloud models.
   */
  checkIdle?: (callsSinceChange: number) => Promise<boolean>;
  /**
   * Ask again for an announced call after each round that made one, not
   * once per turn: GLM 5.3 Flash ended on "Step 3 — ...:" and, asked,
   * made the call, then ended on "Step 4 — ...:" (2026-11-24). Two stops
   * in a row with no call between still end the turn. Cloud models.
   */
  actNowEachStall?: boolean;
  /**
   * The user's workspace folder. Relative paths are resolved against it when
   * deciding whether two calls are the same, as the main process does
   * before running them.
   */
  workspaceFolder?: string;
  /**
   * Longest tool output passed to the model, in characters. Sized from the
   * context window by the caller; anything longer is cut with a note.
   */
  maxResultChars?: number;
  /**
   * The user pressed Stop. Stopping aborts only the current reply; without
   * this the loop ran the next round anyway, and a stopped reply looked like
   * one cut off at the length limit (2026-09-24).
   */
  isStopped?: () => boolean;
  /**
   * Before the turn ends, ask once to run code it changed and never ran
   * (runReminder.ts). Per model: ModelMetadata.remindToRun
   */
  remindToRun?: boolean;
  /**
   * When a reply after the tool results comes back empty, ask once, and if
   * it is still empty say so in the chat. Off for a Team agent, whose runner
   * asks for its report itself (agentRunner SHORT_REPORT_REQUEST).
   */
  retryEmptyReply?: boolean;
  /**
   * Reads a file as it is now, or null. When an edit_file finds no exact
   * match, the file's closest lines go into the error (closestLines.ts).
   */
  readFile?: (path: string) => Promise<string | null>;
}
