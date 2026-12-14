/**
 * Starting one request of chat() and sending it: the request body, the
 * thinking it asks for, and what a refusal means. A layer of
 * LlamaServerProvider.
 */

import { effortFor } from "../../config/thinking.js";
import {
  HOSTED_REPEAT_TIMES,
  HOSTED_REPEAT_WINDOW,
  RepetitionWatch,
} from "./repetition.js";
import {
  isRetryableStatus,
  parseRetryAfter,
  ProviderBusyError,
} from "../remote/providerRetry.js";
import { checkPosture, overthinks } from "../remote/remoteEndpoint.js";
import type { ChatOptions } from "../chatTypes.js";
import {
  FIXED_PART_SHARE,
  HOSTED_MIN_REPLY_TOKENS,
  HOSTED_STALL_MS,
  overflowedPrompt,
  replyTokenLimit,
  STALL_MS,
  testReplyLimit,
  toolsTooLargeMessage,
} from "./limits.js";
import { appendServerLog } from "./diagnostics.js";
import {
  REASONING_REFUSED,
  REFIT,
  type ChatAttempt,
  type Flight,
} from "./chatAttempt.js";
import type { LlamaServerProvider } from "../LlamaServerProvider.js";
import { ContextView } from "./contextView.js";

export abstract class ChatSend extends ContextView {
  /** The state of one request of chat(), before anything is sent */
  protected beginAttempt(
    message: string,
    options: ChatOptions,
    restarts: number
  ): ChatAttempt {
    this.abortController = new AbortController();
    const signal = options.signal ?? this.abortController.signal;
    const root = this.owner();
    this.rescueAction = null;
    const rescued = new AbortController();
    this.rescueController = rescued;
    const flight: Flight = {
      session: this as unknown as LlamaServerProvider,
      startedAt: Date.now(),
      lastProgressAt: Date.now(),
      phase: "reading",
    };
    root.inFlight = flight;
    this.lastSummary = null;
    this.lastCapsule = null;
    return {
      message,
      options,
      restarts,
      signal,
      userMessage: { role: "user", content: message },
      startedAt: performance.now(),
      flight,
      rescued,
      stalled: new AbortController(),
      looping: new AbortController(),
      thoughtWatch: options.afterLoop
        ? null
        : this.endpoint
          ? new RepetitionWatch(HOSTED_REPEAT_WINDOW, HOSTED_REPEAT_TIMES)
          : new RepetitionWatch(),
      stallTimer: undefined,
      stallMs: this.endpoint ? HOSTED_STALL_MS : STALL_MS,
      furthestRead: 0,
      furthestWritten: 0,
      firstTokenAt: null,
      reply: "",
      thinking: "",
      final: null,
      promptTokens: 0,
      thinks: false,
      retryWithoutThinking: false,
      restartAfterStall: false,
      refitFrom: null,
      refusedReasoning: false,
      finishReason: "",
      providerFailure: null,
      rescue: null,
      requestBody: {},
    };
  }

  /** Progress came: the stall timer starts again */
  protected watchForStall(a: ChatAttempt): void {
    a.flight.lastProgressAt = Date.now();
    clearTimeout(a.stallTimer);
    a.stallTimer = setTimeout(() => a.stalled.abort(), a.stallMs);
  }

  protected checkFixedPart(): void {
    // The fixed part of every request: the system prompt and the tools.
    // Notion's 77 tools alone made a 65,281-token first request for a
    // 32,768-token window, and the user saw llama-server's raw error
    // (2026-11-14). Said plainly instead, with what to do about it
    const fixedTokens = Math.round(
      (this.systemContent().length + this.nativeToolChars) / 3
    );
    if (
      !this.endpoint &&
      this.contextSize > 0 &&
      fixedTokens > this.contextSize * FIXED_PART_SHARE
    ) {
      throw new Error(toolsTooLargeMessage(fixedTokens, this.contextSize));
    }
  }

  /** Send the request; the reply's stream, or a throw that chat() sorts out */
  protected async sendChat(
    a: ChatAttempt
  ): Promise<ReadableStream<Uint8Array>> {
    // "none" in the catalog: never thinks. The user's level comes first,
    // except that SHIELD may still ask for no thinking (a retry, a note)
    const level = this.root().thinkingLevel;
    // A hosted model that thought to the reply limit on Default thinks
    // low from then on (overthinks); a level the user chose is kept
    const tamed =
      a.options.effort ??
      (level === "default" && this.endpoint && overthinks(this.endpoint)
        ? ("low" as const)
        : undefined);
    a.thinks =
      (tamed !== undefined && a.options.thinking !== false) ||
      (a.options.thinking !== false &&
        level !== "instant" &&
        (level !== "default" || this.reasoningEffort !== "none"));
    const effort =
      tamed ?? effortFor(level, !!this.endpoint) ?? this.reasoningEffort;
    appendServerLog(
      `[SHIELD] chat request, thinking ${a.thinks ? "on" : "off"}` +
        (this.nativeTools.length > 0
          ? `, ${this.nativeTools.length} native tools`
          : "")
    );
    a.requestBody = this.shape({
      messages: this.messages(a.userMessage),
      stream: true,
      stream_options: { include_usage: true },
      // Live progress: reading once per batch, then a count per token
      // that includes thinking, which is not streamed as content
      return_progress: true,
      timings_per_token: true,
      cache_prompt: true,
      temperature: a.options.temperature ?? 0.7,
      // A ceiling, so a short reply costs no more. Hosted models need it
      // too: deepseek-v4.1-flash's thinking and a test file's write_file
      // went past the 2,048 setting and the call was cut off (2026-11-15)
      max_tokens: this.endpoint
        ? (testReplyLimit() ??
          Math.min(
            Math.max(
              replyTokenLimit(a.options.maxTokens),
              HOSTED_MIN_REPLY_TOKENS
            ),
            this.endpoint.maxOutputTokens ?? Infinity
          ))
        : replyTokenLimit(a.options.maxTokens),
      top_p: a.options.topP ?? 0.9,
      top_k: a.options.topK ?? 40,
      repeat_penalty: a.options.repeatPenalty ?? 1.1,
      ...(this.presencePenalty !== undefined
        ? { presence_penalty: this.presencePenalty }
        : {}),
      ...(this.nativeTools.length > 0 ? { tools: this.nativeTools } : {}),
      ...(!a.thinks
        ? { chat_template_kwargs: { enable_thinking: false } }
        : effort && effort !== "none"
          ? { reasoning_effort: effort }
          : {}),
    });
    if (this.endpoint) {
      appendServerLog(
        `[SHIELD] hosted request: max_tokens ${String(a.requestBody.max_tokens)}, reasoning ${JSON.stringify(a.requestBody.reasoning ?? null)}, tool_choice ${JSON.stringify(a.requestBody.tool_choice ?? null)}`
      );
    }
    // A hosted model reports no reading progress: say what it is doing
    if (this.endpoint) {
      a.options.onProgress?.({
        phase: "waiting",
        provider: this.endpoint.providerName,
        afterTools: /<tool_result\b|^You executed \d+ tool call/.test(
          a.message
        ),
        since: Date.now(),
      });
    }
    const response = await fetch(this.chatUrl(), {
      method: "POST",
      headers: this.chatHeaders(),
      signal: AbortSignal.any([
        a.signal,
        a.stalled.signal,
        a.looping.signal,
        a.rescued.signal,
      ]),
      body: JSON.stringify(a.requestBody),
    });
    if (!response.ok || !response.body) {
      const text = await response.text();
      // A model that will not take the reasoning setting (one that must
      // think, say): once, without it, and not again for this model
      const hosted = this.endpoint;
      if (
        hosted &&
        !hosted.reasoningRejected &&
        response.status === 400 &&
        /reason|effort|thinking/i.test(text) &&
        // As sent: already in the provider's form (adaptRequestBody)
        a.requestBody.reasoning !== undefined
      ) {
        hosted.reasoningRejected = true;
        appendServerLog(
          `[SHIELD] the provider refused the reasoning setting: sent again without it (${text.slice(0, 160)})`
        );
        throw REASONING_REFUSED;
      }
      if (hosted && isRetryableStatus(response.status)) {
        throw new ProviderBusyError(
          this.httpError(response.status, text),
          response.status,
          parseRetryAfter(response.headers.get("retry-after"))
        );
      }
      const measured = this.endpoint
        ? this.hostedOverflowSize(response.status, text)
        : overflowedPrompt(text);
      if (measured !== null && this.refitting && this.endpoint) {
        throw new Error(
          `The conversation is too long for ${this.endpoint.model}, even after making room. Start a new chat for the next part of the work, or pick a model with a larger window.`
        );
      }
      if (measured === null || this.refitting) {
        throw new Error(this.httpError(response.status, text));
      }
      a.refitFrom = measured;
      throw REFIT;
    }
    // A hosted provider says how it served the request, before the reply:
    // when zero data retention is required and it did not, stop here and
    // keep nothing of what it would have said
    const endpoint = this.endpoint;
    if (endpoint) {
      try {
        this.lastServedBy = checkPosture(endpoint, response.headers);
      } catch (error) {
        await response.body.cancel().catch(() => undefined);
        throw error;
      }
    }
    return response.body;
  }
}
