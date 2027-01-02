/**
 * Reading a reply's stream, and sorting out why a request ended early: a
 * layer of LlamaServerProvider
 */

import { chunkProgress, deltaThought, SseParser } from "./sse.js";
import {
  NativeCallWriter,
  RESULT_FRAMING,
  type ToolCallDelta,
} from "./nativeCalls.js";
import { retryKind } from "../remote/providerRetry.js";
import { markThinksAnyway, thinksAnyway } from "../remote/remoteEndpoint.js";
import { STALL_MS, THOUGHT_DESPITE_OFF_CHARS } from "./limits.js";
import {
  appendServerLog,
  appendThoughtLog,
  logStallDetails,
} from "./diagnostics.js";
import { REASONING_REFUSED, REFIT, type ChatAttempt } from "./chatAttempt.js";
import { ChatSend } from "./chatSend.js";

export abstract class ChatReply extends ChatSend {
  /** The streamed reply: its text, calls, thinking and progress */
  protected async readReply(
    a: ChatAttempt,
    body: ReadableStream<Uint8Array>
  ): Promise<void> {
    const parser = new SseParser();
    const decoder = new TextDecoder();
    const reader = body.getReader();
    /** The reply's own text (not its calls), for the result-framing check */
    let written = "";
    let lastThoughtReport = 0;
    let thinkingSince = 0;
    let structuredDeltas = 0;
    const calls = new NativeCallWriter(
      (tool) => this.toolServers.get(tool) ?? "filesystem"
    );
    reading: for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      for (const chunk of parser.push(
        decoder.decode(value, { stream: true })
      )) {
        const thought = deltaThought(chunk.choices?.[0]?.delta);
        if (thought) a.thinking += thought;
        if (thought && this.endpoint) {
          const now = Date.now();
          if (now - lastThoughtReport > 250) {
            lastThoughtReport = now;
            a.options.onProgress?.({
              phase: "thinking",
              // ~4 characters a token: the provider counts only at the end
              thought: Math.round(a.thinking.length / 4),
              since: thinkingSince || (thinkingSince = now),
            });
          }
        }
        if (thought && a.thoughtWatch?.push(thought)) a.looping.abort();
        const deltas = (
          chunk.choices?.[0]?.delta as { tool_calls?: ToolCallDelta[] }
        )?.tool_calls;
        const text =
          (chunk.choices?.[0]?.delta?.content ?? "") +
          (deltas ? calls.push(deltas) : "");
        if (text) {
          a.firstTokenAt ??= performance.now();
          a.reply += text;
          a.options.onToken?.(text);
        }
        const content = chunk.choices?.[0]?.delta?.content;
        if (content) written += content;
        // The same written as plain text: IQ1_M went on for 5 minutes
        // with made-up results and was summarised 8 times (2026-11-05)
        // Both are llama-server's failure, never checked on a hosted
        // model, whose reply may well quote that framing
        const imagined =
          content &&
          !this.endpoint &&
          this.nativeTools.length > 0 &&
          RESULT_FRAMING.test(written.slice(-content.length - 40));
        if ((deltas && !this.endpoint && calls.ranPastCall()) || imagined) {
          appendServerLog(
            "[SHIELD] the reply ran on into a result the model wrote itself: reply ended there"
          );
          // Only text the model wrote as its own: the framing is cut off
          if (imagined) {
            const at = a.reply.search(RESULT_FRAMING);
            if (at >= 0) a.reply = a.reply.slice(0, at).trimEnd();
          }
          await reader.cancel().catch(() => undefined);
          break reading;
        }
        const progress = chunkProgress(chunk, a.promptTokens);
        const advanced =
          progress?.phase === "reading"
            ? progress.done > a.furthestRead
            : progress?.phase === "writing" &&
              progress.generated > a.furthestWritten;
        if (text || thought || progress?.phase === "writing") {
          a.flight.phase = "writing";
        }
        if (progress?.phase === "reading") {
          a.furthestRead = Math.max(a.furthestRead, progress.done);
        } else if (progress?.phase === "writing") {
          a.furthestWritten = Math.max(a.furthestWritten, progress.generated);
        }
        if (text || thought || advanced) this.watchForStall(a);
        if (progress?.phase === "reading") a.promptTokens = progress.total;
        if (progress) a.options.onProgress?.(progress);
        if (chunk.timings || chunk.usage)
          a.final = { ...(a.final ?? {}), ...chunk };
        if (deltas) structuredDeltas++;
        const ended = (
          chunk.choices?.[0] as { finish_reason?: string | null } | undefined
        )?.finish_reason;
        if (ended) a.finishReason = ended;
      }
    }
    if (this.endpoint) {
      // What the provider sent back: structured calls, or calls written
      // into the text (a gateway that does not parse the model's markup)
      appendServerLog(
        `[SHIELD] hosted reply: ${structuredDeltas} tool-call chunks, ` +
          `DSML in text: ${a.reply.includes("DSML") ? "yes" : "no"}, ` +
          `finish: ${a.finishReason || "none"}, thinking streamed: ${a.thinking.length} chars, ` +
          `usage ${JSON.stringify(a.final?.usage ?? null)}`
      );
      // Asked not to think, and thought anyway: "no thinking" is the
      // least effort for this model from now on (remoteEndpoint.ts)
      if (
        !a.thinks &&
        a.thinking.length > THOUGHT_DESPITE_OFF_CHARS &&
        !thinksAnyway(this.endpoint)
      ) {
        markThinksAnyway(this.endpoint);
        appendServerLog(
          `[SHIELD] ${this.endpoint.model} thought ${a.thinking.length} chars when asked not to: "no thinking" is sent as effort low from now on`
        );
      }
    }
    const closing = calls.finish();
    if (closing) {
      a.reply += closing;
      a.options.onToken?.(closing);
    }
  }

  /**
   * Why the request ended early, noted on the attempt for afterAttempt to
   * act on; thrown again when it is not one SHIELD handles
   */
  protected async classifyFailure(
    a: ChatAttempt,
    error: unknown
  ): Promise<void> {
    const failure =
      this.endpoint && !a.signal.aborted && a.reply === ""
        ? retryKind(error)
        : null;
    if (error === REFIT || error === REASONING_REFUSED) {
      // Nothing was written; room is made, or it goes again, below
      if (error === REASONING_REFUSED) a.refusedReasoning = true;
    } else if (failure) {
      a.providerFailure = { kind: failure, error };
    } else if (a.rescued.signal.aborted && !a.signal.aborted) {
      console.log(
        `[LlamaServer] Request cut off by the user: ${this.rescueAction}`
      );
      appendServerLog(
        `[SHIELD] request cut off by the user: ${this.rescueAction}`
      );
      a.rescue = this.rescueAction;
    } else if (a.looping.signal.aborted && !a.signal.aborted) {
      console.log(
        "[LlamaServer] The model's thinking repeated itself; sending the message again without thinking"
      );
      appendServerLog(
        `[SHIELD] thinking repeated itself after ${a.thinking.length} chars: request aborted, sending it again without thinking. Its end: ${JSON.stringify(a.thinking.slice(-400))}`
      );
      a.retryWithoutThinking = true;
    }
    // Stopped by the user: keep what was generated, like LlamaChatSession
    else if (a.stalled.signal.aborted && !a.signal.aborted) {
      // Never for a hosted model: the stalled request is the user's
      // messages, and there is no local server to look at
      if (process.env.SHIELD_SERVER_LOG && !this.endpoint) {
        appendServerLog(
          `[SHIELD] no progress for ${STALL_MS / 60000} minutes: request given up. /slots: ${await fetch(
            `${this.baseUrl}/slots`,
            { signal: AbortSignal.timeout(3000) }
          )
            .then((r) => r.text())
            .catch((e: Error) => `unreadable (${e.message})`)}`
        );
        logStallDetails(a.requestBody);
      }
      // Once: a server that freezes again on the same message is not
      // helped by a third try
      if (a.restarts > 0) {
        throw new Error(
          this.endpoint
            ? `${this.serverName()} made no progress for ${a.stallMs / 60000} minutes, also on a second try, and was given up on.`
            : `llama-server made no progress for ${STALL_MS / 60000} minutes, also after a restart, and was given up on. Stop and reload the model.`
        );
      }
      a.restartAfterStall = true;
    } else if (
      !a.signal.aborted &&
      // fetch's error for a broken connection
      error instanceof TypeError &&
      (await this.serverDied(2000))
    ) {
      appendServerLog("[SHIELD] llama-server ended during a reply");
      if (a.restarts > 0) {
        throw new Error(
          "The model's server stopped while answering, also after a restart. Load the model again, or choose a smaller context size."
        );
      }
      a.restartAfterStall = true;
    } else if (!a.signal.aborted) throw error;
  }

  /** Whatever way the request ended */
  protected endAttempt(a: ChatAttempt): void {
    const root = this.owner();
    clearTimeout(a.stallTimer);
    this.abortController = null;
    this.rescueController = null;
    if (root.inFlight === a.flight) root.inFlight = null;
    if (process.env.SHIELD_THOUGHT_LOG && !this.endpoint) {
      appendThoughtLog({
        session: this.systemPrompt.slice(0, 60),
        message: a.message.slice(0, 2000),
        promptTokens: a.promptTokens,
        thinking: a.thinking,
        reply: a.reply,
        seconds: +((performance.now() - a.startedAt) / 1000).toFixed(1),
      });
    }
  }
}
