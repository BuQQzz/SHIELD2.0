/**
 * A SHIELD-managed llama-server (main process only)
 *
 * Runs models that need placement node-llama-cpp cannot do - for MoE models,
 * experts in system RAM with attention and the KV cache on the GPU. SHIELD
 * starts the server on a free localhost port, keeps the chat history itself
 * (the server is stateless per request) and streams replies over the
 * OpenAI-compatible API.
 *
 * The class is built in layers, each a file in llamaServer/, from the
 * bottom up:
 * - sessionState: the fields, and views of them every layer uses
 * - serverLaunch: one start of the server (serverExit: how it ends)
 * - serverProcess: loading, stopping and restarting the server
 * - serverRequests: requests outside the chat stream, provider retries
 * - roomMaking: keeping the history inside the window
 * - contextView: what fills the window, for the chat's meter
 * - chatSend, chatReply, chatChecks: one request of chat(), in order
 *   (chatAttempt holds its state)
 * - this file: forked sessions, chat() itself, the reply as it is kept,
 *   and setting or clearing the history
 * Limits are in limits.ts, the thinking sent back in requestThinking.ts,
 * the memory hooks in memoryHooks.ts and the test-run logs in
 * diagnostics.ts
 */

import { unswallowQwenCalls } from "../handlers/toolCallParsing.js";
import { requestCost, type Usage } from "./remote/cost.js";
import type { ToolDefinition } from "../types/prompts.js";
import { stripRemovalNotes } from "./historyCompaction.js";
import { appendServerLog } from "./llamaServer/diagnostics.js";
import { restoreHistory, type SavedMessage } from "./taskCapsule.js";
import type { ChatOptions } from "./chatTypes.js";
import { nextPromptTokens } from "./llamaServer/limits.js";
import { keptThinking } from "./llamaServer/requestThinking.js";
import type { ChatAttempt } from "./llamaServer/chatAttempt.js";
import { ChatChecks } from "./llamaServer/chatChecks.js";

export class LlamaServerProvider extends ChatChecks {
  /**
   * A chat of its own on this server: its own system prompt, history and
   * summaries, the same process and window. Sub-agents each work in one, so
   * a coder's reading never fills the orchestrator's context. The server has
   * one slot, so requests of different sessions take turns, and a session
   * that comes back re-reads its prompt. A session cannot start or stop the
   * server.
   */
  fork(
    systemPrompt: string,
    options: {
      keepWholeHistory?: boolean;
      /**
       * The agent's tools, sent natively as for the main session; empty
       * when the model takes the text form. Agents used the text form only
       * until the user decided on native calls for them too (2026-11-07)
       */
      tools?: ToolDefinition[];
    } = {}
  ): LlamaServerProvider {
    if (!this.isRunning()) {
      throw new Error("No model loaded. Call loadModel() first");
    }
    const session = new LlamaServerProvider();
    session.parent = this;
    session.contextSize = this.contextSize;
    session.trainContextSize = this.trainContextSize;
    session.reasoningEffort = this.reasoningEffort;
    session.presencePenalty = this.presencePenalty;
    session.applySystemPrompt(systemPrompt, options.tools ?? []);
    session.keepWholeHistory = options.keepWholeHistory ?? false;
    return session;
  }

  /** `restarts`: times the server was restarted after a stall during this message */
  async chat(
    message: string,
    options: ChatOptions = {},
    restarts = 0
  ): Promise<string> {
    // Crashed since the last message: started again, not "no model loaded"
    if (await this.serverDied()) await this.restartServer();
    if (!this.isRunning()) {
      throw new Error("No model loaded. Call loadModel() first");
    }
    const a = this.beginAttempt(message, options, restarts);
    this.checkFixedPart();
    try {
      // Inside the try: Stop while summarising ends the turn like Stop
      // while replying
      await this.makeRoom(
        message,
        AbortSignal.any([a.signal, a.rescued.signal]),
        (progress) => {
          if (progress.phase === "summarising") a.flight.phase = "summarising";
          options.onProgress?.(progress);
        }
      );
      a.flight.phase = "reading";
      this.watchForStall(a);
      const body = await this.sendChat(a);
      await this.readReply(a, body);
    } catch (error) {
      await this.classifyFailure(a, error);
    } finally {
      this.endAttempt(a);
    }
    return (await this.afterAttempt(a)) ?? this.recordReply(a);
  }

  /** The reply goes into the history, and its stats are kept */
  private async recordReply(a: ChatAttempt): Promise<string> {
    // A call the server ran on past its value goes into the history as the
    // calls recovered from it: the model copied the broken one next round
    const content =
      this.nativeTools.length > 0 && !this.endpoint
        ? unswallowQwenCalls(a.reply)
        : a.reply;
    // Once, on SHIELD's own server: a reply with a call is the last one
    // again, word for word (a plain answer may well be: "Done."). Qwen3.8 IQ1_M at temperature 0.5 sent the same 435
    // characters and call four times, each after being told the call had
    // been made, until the loop guard stopped it (2026-11-05)
    const previous = [...this.history]
      .reverse()
      .find((m) => m.role === "assistant");
    if (
      !this.varying &&
      !a.signal.aborted &&
      content.includes("<tool_call>") &&
      content === previous?.content
    ) {
      appendServerLog(
        "[SHIELD] the same reply as last time: sent once more, sampled more loosely"
      );
      this.varying = true;
      try {
        return await this.chat(
          a.message,
          {
            ...a.options,
            temperature: Math.min(1, (a.options.temperature ?? 0.7) + 0.4),
          },
          a.restarts
        );
      } finally {
        this.varying = false;
      }
    }
    // A removal note the model copied stays out of its history: from its
    // own turns it learns to write more (historyCompaction, 2026-11-09)
    const kept = keptThinking(a.thinking);
    this.history.push(a.userMessage, {
      role: "assistant",
      content: stripRemovalNotes(content),
      ...(kept ? { reasoning: kept } : {}),
    });
    if (a.final?.usage) {
      this.lastContextTokens = nextPromptTokens(a.final.usage, a.reply + kept);
    }

    const endedAt = performance.now();
    const outputTokens =
      a.final?.timings?.predicted_n ?? a.final?.usage?.completion_tokens ?? 0;
    const hostedBy = this.endpoint ? this.lastServedBy : null;
    let spent = this.endpoint
      ? requestCost(a.final?.usage as Usage | undefined, this.endpoint.pricing)
      : undefined;
    // An agent's requests are not chat messages: their cost goes on the
    // main session's next reply, so the chat's total counts the team
    if (spent && this.parent) {
      this.root().addUnreportedCost(spent);
      spent = undefined;
    }
    const cost = spent && {
      cost: spent.charged + this.unreportedCost.charged,
      ...(spent.listed !== undefined
        ? { listedCost: spent.listed + this.unreportedCost.listed }
        : {}),
    };
    if (cost) this.unreportedCost = { charged: 0, listed: 0 };
    this.lastStats = {
      outputTokens,
      tokensPerSecond:
        a.final?.timings?.predicted_per_second ??
        // A hosted model's count includes thinking the stream never shows,
        // so timing from the first visible word would overstate its speed:
        // over the whole reply it is the speed the user actually got
        outputTokens /
          Math.max(
            (endedAt -
              (this.endpoint ? a.startedAt : (a.firstTokenAt ?? a.startedAt))) /
              1000,
            1e-3
          ),
      durationMs: endedAt - a.startedAt,
      ...(hostedBy
        ? { servedBy: { provider: hostedBy.provider, zdr: hostedBy.zdr } }
        : {}),
      ...(cost ?? {}),
    };
    const readingSeconds = ((a.firstTokenAt ?? endedAt) - a.startedAt) / 1000;
    console.log(
      `[LlamaServer] Inference complete: ${outputTokens} tokens, ` +
        `${this.lastStats.tokensPerSecond.toFixed(1)} tok/s, ` +
        `first token after ${readingSeconds.toFixed(1)}s, ` +
        `input ${a.final?.timings?.prompt_n ?? "?"} new tokens`
    );
    return a.reply;
  }

  setChatHistory(messages: SavedMessage[]): void {
    // Only what the model reads: the chat's messages also carry ids, stats
    // and tool metadata, which went to the server with every request
    const { history, saved } = restoreHistory(messages);
    this.history = history;
    this.thoughtFloor = 0;
    this.capsule = null;
    this.capsuleReplacedEntries = 0;
    this.savedCapsule = saved;
    this.lastContextTokens = this.estimateTokens();
    // The chat whole if it fits, else as it was left: a restored chat that
    // needed a summary would otherwise write it again before the next
    // message, 5-15 s of reading and writing
    this.makeRoomCheaply(0);
  }

  clearHistory(): void {
    this.history = [];
    this.thoughtFloor = 0;
    this.capsule = null;
    this.capsuleReplacedEntries = 0;
    this.savedCapsule = null;
    this.lastContextTokens = 0;
  }
}
