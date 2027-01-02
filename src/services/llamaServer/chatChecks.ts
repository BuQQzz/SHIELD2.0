/**
 * After a request: whether to send the message again (made room, a nudge,
 * a restart, without thinking, a cut or lost call, an empty reply) or to
 * give up with a plain error. A layer of LlamaServerProvider.
 */

import type { Usage } from "../remote/cost.js";
import { callDropped, callLost, cutCallStart } from "../remote/replyLimits.js";
import { markOverthinks } from "../remote/remoteEndpoint.js";
import {
  NUDGE_NOTE,
  EMPTY_REPLY_NOTE,
  THOUGHT_OUT_NOTE,
  CUT_CALL_NOTE,
  LOST_CALL_NOTE,
} from "./rescue.js";
import { appendServerLog } from "./diagnostics.js";
import type { ChatAttempt } from "./chatAttempt.js";
import { ChatReply } from "./chatReply.js";

export abstract class ChatChecks extends ChatReply {
  /**
   * The message's next try, or an error; undefined when the reply stands
   * and goes into the history (recordReply)
   */
  protected async afterAttempt(a: ChatAttempt): Promise<string | undefined> {
    // Nothing of a dropped reply is kept: the history is as it was
    if (a.refusedReasoning) return this.chat(a.message, a.options, a.restarts);
    if (a.providerFailure) {
      return this.retryAfterProviderFailure(
        a.message,
        a.options,
        a.restarts,
        a.providerFailure
      );
    }
    if (a.refitFrom !== null) {
      // Room made from the server's own count, once: a prompt refused
      // again is more than clearing and a summary can bring down. The
      // latest exchange's payloads go too, which making room never clears:
      // a 5,360-character read and a 5,763-character write_file held the
      // window over after the summary, and the same prompt was sent again
      // (Qwen3.8 27B at 8K, 2026-11-05). A file can be read again.
      appendServerLog(
        `[SHIELD] prompt of ${a.refitFrom} tokens refused as over the window: made room and sent once more`
      );
      this.lastContextTokens = a.refitFrom - a.message.length / 3;
      this.clearPayloads(0);
      this.refitting = true;
      try {
        return await this.chat(a.message, a.options, a.restarts);
      } finally {
        this.refitting = false;
      }
    }
    if (a.rescue === "nudge") {
      const nudged = a.message.endsWith(NUDGE_NOTE)
        ? a.message
        : a.message + NUDGE_NOTE;
      return this.chat(nudged, { ...a.options, thinking: false }, a.restarts);
    }
    if (a.rescue === "restart" || a.restartAfterStall) {
      await this.restartServer();
      return this.chat(
        a.message,
        a.options,
        a.restarts + (a.restartAfterStall ? 1 : 0)
      );
    }
    // "skip" goes on like Stop: what was written is kept
    if (a.retryWithoutThinking) {
      return this.chat(
        a.message,
        { ...a.options, thinking: false, afterLoop: true },
        a.restarts
      );
    }
    // A hosted reply that reached max_tokens inside a tool call: the call's
    // arguments end mid-value and would fail as malformed, and the model
    // tends to send the same large call again. Dropped, and sent once more
    // asking for smaller pieces, as opencode does on an output limit
    // (research, 2026-11-23)
    // A local model's native call too: SHIELD closes its tags itself, so
    // cutOffToolCall never saw it was cut. Half a page of Bonsai 2.5's was
    // saved as if whole (website test, 2026-12-29)
    // A provider that drops a cut call leaves an empty reply: told from a
    // thought-out one by where the tokens went (replyLimits.ts callDropped)
    const atLimit =
      (this.endpoint !== null || this.nativeTools.length > 0) &&
      !a.signal.aborted &&
      a.finishReason === "length";
    const cutAt = !atLimit
      ? null
      : a.reply.trim() !== ""
        ? cutCallStart(a.reply)
        : this.endpoint &&
            callDropped(
              a.final?.usage as Usage | undefined,
              a.thinking.length,
              typeof a.requestBody.max_tokens === "number"
                ? a.requestBody.max_tokens
                : undefined
            )
          ? 0
          : null;
    if (cutAt !== null) {
      if (!a.message.includes(CUT_CALL_NOTE)) {
        appendServerLog(
          `[SHIELD] the reply reached its output limit inside a tool call (${a.reply.length - cutAt} chars of it): dropped and sent once more asking for smaller pieces`
        );
        this.carryCost(a.final);
        return this.chat(a.message + CUT_CALL_NOTE, a.options, a.restarts);
      }
      throw new Error(
        `${this.endpoint?.model ?? "The model"} reached its reply limit in the middle of a tool call, twice. Ask it to write the file in smaller parts.`
      );
    }
    // "length" far short of the limit: the provider ended the reply, not the
    // limit. GLM 5.3 Flash's replies ended at ~50 of 32,768 tokens again and
    // again, with max_tokens 32768 sent (2026-11-24)
    const spentTokens =
      (a.final?.usage as Usage | undefined)?.completion_tokens ?? 0;
    const endedEarly =
      a.finishReason === "length" &&
      typeof a.requestBody.max_tokens === "number" &&
      spentTokens > 0 &&
      spentTokens < a.requestBody.max_tokens / 2;
    // Each note below is sent at most once per message (includes, not
    // endsWith): the lost-call and empty-reply notes took turns at the end
    // of the message and resent GLM 5.3 Flash's step 183 times (2026-11-24)
    // A call the provider lost on the way: the reply ended normally, with no
    // call, though far more was written than its thinking and text
    // (replyLimits.ts callLost). Asked for again, once per message
    if (
      this.endpoint &&
      !a.signal.aborted &&
      // "length" at the limit is a cut call (above); far short of it, the
      // provider ended a call it lost: GLM 5.3 Flash, 46 of 32,768 tokens
      (a.finishReason !== "length" ||
        (typeof a.requestBody.max_tokens === "number" &&
          ((a.final?.usage as Usage | undefined)?.completion_tokens ?? 0) <
            a.requestBody.max_tokens / 2)) &&
      !a.reply.includes("<tool_call>") &&
      !a.message.includes(LOST_CALL_NOTE) &&
      callLost(
        a.final?.usage as Usage | undefined,
        a.thinking.length,
        a.reply.length
      )
    ) {
      appendServerLog(
        `[SHIELD] the reply ended with no call though ${(a.final?.usage as Usage | undefined)?.completion_tokens} tokens were written (${a.reply.length} chars of text): the provider lost a call, asked for it again`
      );
      this.carryCost(a.final);
      return this.chat(a.message + LOST_CALL_NOTE, a.options, a.restarts);
    }
    // A hosted model thought until the reply limit and wrote nothing: GLM
    // 5.3 Flash spent all 32,768 tokens (138K characters, 7 minutes) on
    // the first step of a long task, then did it again with thinking off,
    // and the turn ended with nothing said (2026-11-23). Once more with the
    // least thinking and a note; then said plainly, not left silent.
    if (
      this.endpoint &&
      !a.signal.aborted &&
      a.finishReason === "length" &&
      !endedEarly &&
      a.reply.trim() === "" &&
      a.thinking.length > 0
    ) {
      if (this.root().thinkingLevel === "default") {
        markOverthinks(this.endpoint);
      }
      if (!a.message.includes(THOUGHT_OUT_NOTE)) {
        appendServerLog(
          `[SHIELD] thinking used the whole reply limit (${a.thinking.length} chars) and nothing was written: sent once more at low effort with a note`
        );
        this.carryCost(a.final);
        return this.chat(
          a.message + THOUGHT_OUT_NOTE,
          { ...a.options, thinking: true, effort: "low" },
          a.restarts
        );
      }
      throw new Error(
        `${this.endpoint.model} spent its whole reply on thinking, twice, and wrote nothing. Set Thinking to Low or Instant for it, then ask again.`
      );
    }
    // Once: nothing at all came back (a hosted model too)
    if (
      a.reply.trim() === "" &&
      !a.signal.aborted &&
      !a.message.includes(EMPTY_REPLY_NOTE)
    ) {
      appendServerLog("[SHIELD] empty reply: sent once more with a note");
      return this.chat(
        a.message + EMPTY_REPLY_NOTE,
        { ...a.options, thinking: false },
        a.restarts
      );
    }
    // Empty again: the turn ended with nothing said, and looked finished
    if (this.endpoint && a.reply.trim() === "" && !a.signal.aborted) {
      throw new Error(
        endedEarly
          ? `${this.serverName()} keeps ending ${this.endpoint.model}'s replies early (at ${spentTokens} of ${String(a.requestBody.max_tokens)} tokens), before its tool call comes through. This is on the provider's side: ask again later, or use another model for this task.`
          : `${this.endpoint.model} sent back an empty reply twice. Ask again, or try another model.`
      );
    }
    return undefined;
  }
}
