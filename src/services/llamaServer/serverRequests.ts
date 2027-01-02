/**
 * Requests other than the chat's stream (a summary note, a title), where
 * they go, and retrying a provider that failed: a layer of
 * LlamaServerProvider
 */

import { cleanTitle, titleFromMessage } from "../titleGenerator.js";
import type { ChatStreamChunk } from "./sse.js";
import { requestCost, type Usage } from "../remote/cost.js";
import { hostedOverflow } from "../remote/replyLimits.js";
import {
  isRetryableStatus,
  nextRetryDelay,
  parseRetryAfter,
  ProviderBusyError,
  retryReason,
  waitOrAbort,
  type RetryKind,
} from "../remote/providerRetry.js";
import {
  adaptRequestBody,
  checkPosture,
  completionsUrl,
  describeHttpError,
  requestHeaders,
} from "../remote/remoteEndpoint.js";
import { HOSTED_NOTE_MAX_TOKENS, NOTE_MAX_TOKENS } from "../taskCapsule.js";
import type { ChatMessage, ChatOptions } from "../chatTypes.js";
import { appendServerLog } from "./diagnostics.js";
import { noteBody } from "./requestThinking.js";
import { ServerProcess } from "./serverProcess.js";

export abstract class ServerRequests extends ServerProcess {
  /** Where chat completions go: this server, or the hosted provider */
  protected chatUrl(): string {
    const endpoint = this.endpoint;
    return endpoint
      ? completionsUrl(endpoint)
      : `${this.baseUrl}/v1/chat/completions`;
  }

  protected chatHeaders(): Record<string, string> {
    const endpoint = this.endpoint;
    return endpoint
      ? requestHeaders(endpoint)
      : { "Content-Type": "application/json" };
  }

  /** A request written for llama-server, as the endpoint takes it */
  protected shape(body: Record<string, unknown>): Record<string, unknown> {
    const endpoint = this.endpoint;
    return endpoint ? adaptRequestBody(body, endpoint) : body;
  }

  /** What to call the thing that serves the chat, in an error */
  protected serverName(): string {
    return this.endpoint?.providerName ?? "llama-server";
  }

  protected httpError(status: number, text: string): string {
    const endpoint = this.endpoint;
    return endpoint
      ? describeHttpError(endpoint.providerName, status, text)
      : `llama-server: HTTP ${status} ${text}`;
  }

  /**
   * One chat completion that is not streamed (a summary, a title), sent the
   * way the chat's own requests are: to a hosted provider it carries the key
   * and the zero-retention demand, and is dropped unless that is confirmed.
   */
  protected async completion(
    body: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<{ choices?: { message?: { content?: string } }[] }> {
    const response = await fetch(this.chatUrl(), {
      method: "POST",
      headers: this.chatHeaders(),
      signal,
      body: JSON.stringify(this.shape(body)),
    });
    if (!response.ok) {
      const text = await response.text();
      // A busy provider during a summary or a title: tried again like a
      // reply (retryAfterProviderFailure), not the end of the turn
      if (this.endpoint && isRetryableStatus(response.status)) {
        throw new ProviderBusyError(
          this.httpError(response.status, text),
          response.status,
          parseRetryAfter(response.headers.get("retry-after"))
        );
      }
      throw new Error(this.httpError(response.status, text));
    }
    const endpoint = this.endpoint;
    if (endpoint) checkPosture(endpoint, response.headers);
    const result = (await response.json()) as {
      choices?: { message?: { content?: string } }[];
      usage?: Usage;
    };
    const cost = endpoint
      ? requestCost(result.usage, endpoint.pricing)
      : undefined;
    if (cost) this.root().addUnreportedCost(cost);
    return result;
  }

  /**
   * A hosted request refused as over the window: the prompt's size to make
   * room from (refitFrom), or null for any other refusal. When the provider
   * gives the model's window and it is smaller than the one SHIELD knew,
   * that one is used from now on.
   */
  protected hostedOverflowSize(status: number, body: string): number | null {
    const over = hostedOverflow(status, body);
    if (!over) return null;
    if (over.limit && over.limit < this.contextSize) {
      appendServerLog(
        `[SHIELD] ${this.endpoint?.model} has a window of ${over.limit} tokens, not ${this.contextSize}: using that from now on`
      );
      this.contextSize = over.limit;
    }
    return (
      over.prompt ?? Math.max(this.contextSize, this.lastContextTokens) + 1
    );
  }

  /** A request whose reply is dropped and sent again still cost money */
  protected carryCost(final: ChatStreamChunk | null): void {
    if (!this.endpoint) return;
    const cost = requestCost(
      final?.usage as Usage | undefined,
      this.endpoint.pricing
    );
    if (cost) this.root().addUnreportedCost(cost);
  }

  /**
   * The provider failed before anything was shown (providerRetry.ts): wait
   * and send the same message again, or give up with the provider's error.
   * Stop during the wait ends the turn as Stop does.
   */
  protected async retryAfterProviderFailure(
    message: string,
    options: ChatOptions,
    restarts: number,
    failure: { kind: RetryKind; error: unknown }
  ): Promise<string> {
    const state = options.providerRetry ?? { attempt: 0, since: Date.now() };
    const retryAfterMs =
      failure.error instanceof ProviderBusyError
        ? failure.error.retryAfterMs
        : undefined;
    const delay = nextRetryDelay(failure.kind, state, retryAfterMs);
    const detail =
      failure.error instanceof Error
        ? failure.error.message
        : String(failure.error);
    if (delay === null) {
      appendServerLog(
        `[SHIELD] provider failed ${state.attempt + 1} times (${failure.kind}): giving up. ${detail.slice(0, 200)}`
      );
      throw failure.error instanceof ProviderBusyError
        ? new Error(detail)
        : new Error(
            `${this.serverName()} could not be reached, also after ${state.attempt} more tries: ${detail}`
          );
    }
    appendServerLog(
      `[SHIELD] provider failed (${failure.kind}, try ${state.attempt + 1}): trying again in ${Math.round(delay / 1000)} s. ${detail.slice(0, 200)}`
    );
    const waiting = new AbortController();
    this.abortController = waiting;
    options.onProgress?.({
      phase: "waiting",
      provider: this.serverName(),
      afterTools: /<tool_result\b|^You executed \d+ tool call/.test(message),
      since: Date.now(),
      retry: {
        attempt: state.attempt + 1,
        reason: retryReason(failure.kind, failure.error),
      },
    });
    const stop = options.signal
      ? AbortSignal.any([options.signal, waiting.signal])
      : waiting.signal;
    await waitOrAbort(delay, stop);
    if (this.abortController === waiting) this.abortController = null;
    if (stop.aborted) return "";
    return this.chat(
      message,
      {
        ...options,
        providerRetry: { attempt: state.attempt + 1, since: state.since },
      },
      restarts
    );
  }

  /**
   * The model's note on the turns about to be removed, told what comes
   * after it (`nextMessage`). `turns`: the history as the last request sent
   * it, before clearing, so the server goes on from its saved state
   * (noteBody).
   */
  protected async writeNote(
    system: string,
    turns: ChatMessage[],
    floor: number,
    nextMessage: string,
    signal: AbortSignal,
    remembered: string[] = []
  ): Promise<string> {
    const result = await this.completion(
      {
        ...noteBody(
          system,
          turns,
          nextMessage,
          this.nativeTools,
          floor,
          remembered,
          Boolean(this.endpoint)
        ),
        cache_prompt: true,
        temperature: 0.2,
        // A hosted model's thinking counts against it, even when asked not
        // to think (thinksAnyway), and its note has the two longer lines
        max_tokens: this.endpoint ? HOSTED_NOTE_MAX_TOKENS : NOTE_MAX_TOKENS,
        // With thinking on, Bonsai 2 spent the note's tokens thinking and
        // its note stopped mid-sentence, before the Offered and Facts
        // lines (growing-project g14, 2026-11-10)
        chat_template_kwargs: { enable_thinking: false },
      },
      signal
    );
    return result.choices?.[0]?.message?.content ?? "";
  }

  /** A title from the first message, without touching the chat history */
  async generateTitle(userMessage: string): Promise<string> {
    const hosted = !!this.endpoint;
    const result = await this.completion({
      messages: [
        {
          role: "user",
          content: `Based on this user message, generate a short, concise title (max 6 words) that describes the topic or question. Only return the title, nothing else.\n\nUser message: "${userMessage}"`,
        },
      ],
      temperature: 0.3,
      // A hosted thinking model cannot be switched off through the standard
      // fields, so its thought counts against this limit: room for some
      max_tokens: hosted ? 400 : 20,
      cache_prompt: false,
      // A thinking model spends all 20 tokens on thought and returns an empty
      // title; templates without the switch ignore it
      chat_template_kwargs: { enable_thinking: false },
    });
    const title = result.choices?.[0]?.message?.content ?? "";
    if (hosted && !title.trim()) {
      console.log(
        "[Remote] The title request came back empty (a thinking model may have used its whole budget thinking); titling the chat from the message instead"
      );
      return titleFromMessage(userMessage);
    }
    return cleanTitle(title);
  }
}
