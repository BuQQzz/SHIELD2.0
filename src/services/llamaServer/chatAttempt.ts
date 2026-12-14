/** One request of LlamaServerProvider.chat(): what it sent and what came back */

import type { ChatStreamChunk } from "./sse.js";
import type { RepetitionWatch } from "./repetition.js";
import type { RetryKind } from "../remote/providerRetry.js";
import type { RequestStatus, RescueAction } from "./rescue.js";
import type { ChatMessage, ChatOptions } from "../chatTypes.js";
import type { LlamaServerProvider } from "../LlamaServerProvider.js";

/**
 * The request in progress on a server, of whichever session: the server
 * has one slot, so there is at most one (rescue.ts). On the root only.
 */
export interface Flight {
  session: LlamaServerProvider;
  startedAt: number;
  lastProgressAt: number;
  phase: RequestStatus["phase"];
}

/** Thrown to end a request refused as over the window, so room is made */
export const REFIT = new Error("prompt over the window");

/** A request sent again without its reasoning setting, which the provider refused */
export const REASONING_REFUSED = new Error("reasoning setting refused");

export interface ChatAttempt {
  message: string;
  options: ChatOptions;
  /** Times the server was restarted after a stall during this message */
  restarts: number;
  /** The caller's signal, else the session's Stop */
  signal: AbortSignal;
  userMessage: ChatMessage;
  startedAt: number;
  flight: Flight;
  /** Aborted by rescue(): the user cut the request off */
  rescued: AbortController;
  /** Aborted when no progress came for `stallMs` */
  stalled: AbortController;
  /**
   * Thought going round in circles: dropped, and the message sent again
   * without thinking (repetition.ts)
   */
  looping: AbortController;
  /**
   * Once per message (ChatOptions.afterLoop); a hosted model's long
   * thinking is held to a stricter test (repetition.ts)
   */
  thoughtWatch: RepetitionWatch | null;
  stallTimer: ReturnType<typeof setTimeout> | undefined;
  stallMs: number;
  /**
   * The most prompt read and tokens written so far, kept apart: one mark
   * for both was set to the prompt's size by the read, and a thinking
   * reply's count stayed under it, so a server writing 22 tok/s was
   * called stalled 5 minutes after the read (2026-10-26)
   */
  furthestRead: number;
  furthestWritten: number;
  firstTokenAt: number | null;
  reply: string;
  /** The reply's thinking */
  thinking: string;
  final: ChatStreamChunk | null;
  /** The whole prompt, once the server says how long it is */
  promptTokens: number;
  /** The request asked the model to think */
  thinks: boolean;
  retryWithoutThinking: boolean;
  restartAfterStall: boolean;
  /** The prompt's size as the server counted it, when it refused it as too long */
  refitFrom: number | null;
  refusedReasoning: boolean;
  /** How the reply ended, as the server said ("length": at max_tokens) */
  finishReason: string;
  /** The provider failed before anything was shown: tried again */
  providerFailure: { kind: RetryKind; error: unknown } | null;
  rescue: RescueAction | null;
  /** What was sent, kept for the server log when it stalls */
  requestBody: Record<string, unknown>;
}
