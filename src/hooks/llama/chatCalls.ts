/** A message sent to the loaded model, whole or streamed token by token */

import { emptyReplyMessage } from "@/utils/emptyReply";
import { useGenerationStore } from "../../store/generationStore";
import { LOOP_NOTE, LoopGuard } from "../../utils/loopGuard";
import { throttleProgress } from "./throttleProgress";

export interface StreamOptions {
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  topK?: number;
  repeatPenalty?: number;
  thinking?: boolean;
}

/** Shows `err` as the hook's error, unless the user cancelled the reply */
export function errorUnlessAborted(
  err: unknown,
  setError: (error: string) => void
): void {
  // Check if this is an abort error (user cancelled)
  const isAbortError =
    err instanceof Error &&
    (err.name === "AbortError" || err.message.includes("abort"));

  if (!isAbortError) {
    // Only set error for actual errors, not user cancellations
    const errorMsg = err instanceof Error ? err.message : "Unknown error";
    setError(errorMsg);
  }
}

/** The model's whole reply to `message` */
export async function chatOnce(
  message: string,
  options?: { temperature?: number; maxTokens?: number }
): Promise<string> {
  const result = await window.llama.chat(message, options);
  if (result.success && result.response) {
    useGenerationStore
      .getState()
      .record(result.stats, result.context, result.summary, result.capsule);
    return result.response;
  } else {
    throw new Error(
      result.error ||
        (result.success
          ? emptyReplyMessage(options?.maxTokens)
          : "Failed to get response")
    );
  }
}

/**
 * The model's reply to `message`, each token passed to `onToken` as it
 * arrives. `hosted`: the model runs at a provider.
 */
export async function chatStreamed(
  message: string,
  onToken: (token: string) => void,
  options: StreamOptions | undefined,
  hosted: boolean
): Promise<string> {
  console.log("[useLlama] sendStreamingMessage called");
  // To a hosted model the message is on its way out: log its size only
  console.log(
    "[useLlama] Message:",
    hosted ? `${message.length} characters` : message.substring(0, 50)
  );
  console.log("[useLlama] Options:", JSON.stringify(options));

  // A reply that repeats itself is stopped, with a note: otherwise it
  // runs to the token limit, minutes on a local model. Not the Stop
  // button: the turn goes on, and a call cut off by it is sent back to
  // the model as failed (toolCallParsing.cutOffToolCall)
  const guard = new LoopGuard();
  // No per-token or full-response logging: both flooded the console
  const unsubscribe = window.llama.onToken((token) => {
    onToken(token);
    if (guard.push(token)) {
      console.warn("[useLlama] The reply is repeating itself; stopping");
      onToken(LOOP_NOTE);
      void window.llama.stopGeneration();
    }
  });
  const { setProgress } = useGenerationStore.getState();
  const unsubscribeProgress = window.llama.onProgress(
    throttleProgress(setProgress)
  );
  let result;
  try {
    result = await window.llama.chatStreaming(message, options);
  } finally {
    unsubscribe();
    unsubscribeProgress();
    setProgress(null);
  }

  if (result.success && result.response) {
    useGenerationStore
      .getState()
      .record(result.stats, result.context, result.summary, result.capsule);
    // llama-server returns what it had when stopped, without the note
    return guard.hasTripped
      ? `${result.response}${LOOP_NOTE}`
      : result.response;
  } else {
    console.error("[useLlama] Failed:", result.error);
    throw new Error(
      result.error ||
        (result.success
          ? emptyReplyMessage(options?.maxTokens)
          : "Failed to get response")
    );
  }
}
