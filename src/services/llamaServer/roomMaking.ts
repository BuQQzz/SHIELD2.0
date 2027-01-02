/**
 * Keeping the history inside the window: clearing old tool output and
 * thinking, and summarising the oldest turns into a capsule. A layer of
 * LlamaServerProvider.
 */

import { openAiTools } from "./nativeCalls.js";
import type { ToolDefinition } from "../../types/prompts.js";
import {
  CLEAR_TO,
  clearingWorthIt,
  LOCAL_MIN_CLEAR_SHARE,
  MIN_CLEAR_SHARE,
  mustCompactAt,
  COMPACT_AT,
  compactHistory,
  compactStaleReads,
  shouldCompact,
} from "../historyCompaction.js";
import {
  keepCharsFor,
  latestExchange,
  summariseOldest,
} from "../taskCapsule.js";
import type { ChatProgress } from "../chatTypes.js";
import { HOSTED_TIDY_TOKENS, MIN_REPLY_TOKENS } from "./limits.js";
import { appendServerLog } from "./diagnostics.js";
import { getMemoryHooks, sharesMemory } from "./memoryHooks.js";
import { thoughtFloorFor } from "./requestThinking.js";
import { ServerRequests } from "./serverRequests.js";

export abstract class RoomMaking extends ServerRequests {
  /**
   * Make room before a request that would fill most of the window
   * (COMPACT_AT), in the cheapest way that is enough:
   * 1. clear old tool payloads, oldest first, keeping the last few
   *    exchanges whole (historyCompaction);
   * 2. clear the last few too, all but the latest exchange - still no model
   *    call, and what large tool results need: at 8K, going straight to
   *    step 4 summarised every tool round, 4-7 s each (2026-09-25).
   *    Steps 1-2 go on to CLEAR_TO once they start;
   * 3. in a restored chat, go back to the capsule it saved;
   * 4. replace the oldest turns with a capsule (taskCapsule).
   * The prompt cache is reused only up to the first changed message, so
   * each costs a slower read of the shortened history - which is why none
   * runs until needed.
   */
  /** Memory may go with this session's requests: local, or shared hosted */
  protected memoryAllowed(): boolean {
    const endpoint = this.endpoint;
    if (!endpoint) return true;
    return sharesMemory(endpoint.providerId, endpoint.model);
  }

  protected async makeRoom(
    nextMessage: string,
    signal: AbortSignal,
    onProgress?: (progress: ChatProgress) => void
  ): Promise<void> {
    // As the last request sent it: the note goes on from there (noteBody)
    const sent = this.history;
    const sentFloor = this.thoughtFloor;
    // Its system message too: going back to a reopened chat's saved capsule
    // (below) changes it, and the server read 23K tokens again for the note,
    // 69 s, in every reopened chat (2026-12-30)
    const sentSystem = this.systemContent();
    if (this.makeRoomCheaply(nextMessage.length)) return;

    onProgress?.({ phase: "summarising" });
    // A hosted model gets the memory check only when memory may go to it
    // (zero retention, or the user shared it): the notes leave the PC
    const memory = this.memoryAllowed();
    const checked = !memory
      ? []
      : await (getMemoryHooks()?.notesToCheck() ?? Promise.resolve([])).catch(
          () => []
        );
    let written = "";
    const summarised = await summariseOldest(
      this.history,
      this.capsule,
      keepCharsFor(
        this.contextSize,
        this.systemPrompt.length + this.nativeToolChars,
        CLEAR_TO
      ),
      async () =>
        (written = await this.writeNote(
          sentSystem,
          sent,
          sentFloor,
          nextMessage,
          signal,
          checked.map((note) => note.text)
        ))
    );
    if (!summarised) return;
    if (written && memory) getMemoryHooks()?.onNote(written, checked);

    const removed = this.history.length - summarised.history.length;
    this.history = summarised.history;
    this.thoughtFloor = thoughtFloorFor(
      this.history,
      Math.max(0, this.thoughtFloor - removed)
    );
    this.capsule = summarised.capsule;
    this.capsuleReplacedEntries += removed;
    this.lastSummary = this.capsuleText();
    this.lastCapsule = {
      ...summarised.capsule,
      modelHistory: summarised.history.map(({ role, content }) => ({
        role,
        content,
      })),
      replacedEntries: this.capsuleReplacedEntries,
    };
    this.lastContextTokens = this.estimateTokens();
    console.log(
      `[LlamaServer] Summarised ${removed} older messages into a capsule of ${this.lastSummary.length} characters`
    );
  }

  /**
   * Steps 1-3 of makeRoom, which need no model call. True once the history
   * leaves room for a message of `nextMessageChars`.
   */
  protected makeRoomCheaply(nextMessageChars: number): boolean {
    const chars = this.historyChars();
    const tokens = this.lastContextTokens;
    const done = this.clearForRoom(nextMessageChars);
    const freed = chars - this.historyChars();
    if (freed > 0) {
      appendServerLog(
        `[SHIELD] made room: cleared ${freed} characters at ~${tokens} tokens ` +
          `(tidying from ${this.tidySize()}, window ${this.contextSize})`
      );
    }
    return done;
  }

  protected clearForRoom(nextMessageChars: number): boolean {
    if (this.keepWholeHistory) return true;
    // Clearing works to the tidying size; a summary waits for the window
    const size = this.tidySize();
    const under = (limit: number) =>
      !shouldCompact(this.lastContextTokens, nextMessageChars, size, limit);
    const underWindow = () =>
      !shouldCompact(
        this.lastContextTokens,
        nextMessageChars,
        this.contextSize,
        COMPACT_AT
      );
    if (under(COMPACT_AT)) return true;

    // Below mustAt the request still fits: clear only if it frees enough
    // to be worth the re-read, else send it as it is (clearingWorthIt)
    const mustAt = mustCompactAt(size, MIN_REPLY_TOKENS);
    const before = {
      history: this.history,
      tokens: this.lastContextTokens,
      floor: this.thoughtFloor,
      chars: this.historyChars(),
    };
    const optional = under(mustAt);

    // Older thinking of this request goes first: it is the cheapest to
    // lose, and the clearing makes the server read again from here anyway
    this.dropOldThoughts();

    // Old copies of files read again since go first: they are out of date
    this.clearStaleReads();
    if (under(CLEAR_TO)) return true;

    // Oldest exchanges first, one at a time, down to CLEAR_TO so that the
    // next file read does not clear again. The last few exchanges are what
    // the model is working from right now: they go only if the older ones
    // were not enough, and the latest one never does
    const latest = this.history.length - latestExchange(this.history);
    for (let keep = Math.max(6, latest); ; keep = Math.max(keep - 2, latest)) {
      this.clearPayloads(keep);
      if (under(CLEAR_TO) || keep === latest) break;
    }
    if (optional) {
      const freed = before.chars - this.historyChars();
      if (
        !clearingWorthIt(
          before.tokens,
          nextMessageChars,
          size,
          mustAt,
          freed,
          this.endpoint ? MIN_CLEAR_SHARE : LOCAL_MIN_CLEAR_SHARE
        )
      ) {
        this.history = before.history;
        this.lastContextTokens = before.tokens;
        this.thoughtFloor = before.floor;
        console.log(
          `[LlamaServer] Left history as it is: clearing would free only ${freed} characters`
        );
      }
      return true;
    }
    // A hosted model past the tidying size but well inside its window: what
    // clearing could not free stays, and no summary is written yet
    if (under(COMPACT_AT) || (size < this.contextSize && underWindow())) {
      return true;
    }
    return this.useSavedCapsule() && underWindow();
  }

  /**
   * Where making room starts. A local model's window. A hosted model's up to
   * HOSTED_TIDY_TOKENS: past it the cheap steps run as for a local model
   * (older thinking, outdated file copies, old tool output), though the
   * window may be far larger (deepseek-v4.1-flash: 655,360 input tokens),
   * since every request sends the whole history and is billed for it. The
   * summary, which loses detail, still waits for the window itself.
   */
  protected tidySize(): number {
    return this.endpoint
      ? Math.min(this.contextSize, HOSTED_TIDY_TOKENS)
      : this.contextSize;
  }

  /**
   * Go back to the capsule a restored chat saved: the turns it replaced
   * leave the history again, with no new note to write. False when there
   * is none.
   */
  protected useSavedCapsule(): boolean {
    const saved = this.savedCapsule;
    if (!saved) return false;
    this.savedCapsule = null;
    this.history = [...saved.modelHistory, ...this.history.slice(saved.start)];
    this.thoughtFloor = thoughtFloorFor(this.history);
    this.capsule = saved.capsule;
    this.capsuleReplacedEntries = saved.replacedEntries;
    this.lastContextTokens = this.estimateTokens();
    console.log(
      `[LlamaServer] Went back to the chat's saved summary of ${saved.replacedEntries} older model messages`
    );
    return true;
  }

  /** Send only the newest thinking that fits THINKING_CHARS from here on */
  protected dropOldThoughts(): void {
    const floor = thoughtFloorFor(this.history, this.thoughtFloor);
    if (floor === this.thoughtFloor) return;
    const before = this.historyChars();
    this.thoughtFloor = floor;
    const saved = before - this.historyChars();
    this.lastContextTokens = Math.max(0, this.lastContextTokens - saved / 3);
    console.log(
      `[LlamaServer] Compacted history: left out ${saved} characters of older thinking`
    );
  }

  /** Clear the results of reads the model has since read again */
  protected clearStaleReads(): void {
    const { history, savedChars } = compactStaleReads(this.history);
    if (savedChars <= 0) return;
    this.history = history;
    this.lastContextTokens = Math.max(
      0,
      this.lastContextTokens - savedChars / 3
    );
    console.log(
      `[LlamaServer] Compacted history: cleared ${savedChars} characters of files read again since`
    );
  }

  /** Clear old tool payloads, leaving the last `keepRecent` entries whole */
  protected clearPayloads(keepRecent: number): void {
    const { history, savedChars } = compactHistory(this.history, keepRecent);
    if (savedChars === 0) return;
    this.history = history;
    this.lastContextTokens = Math.max(
      0,
      this.lastContextTokens - savedChars / 3
    );
    console.log(
      `[LlamaServer] Compacted history: cleared ${savedChars} characters of old tool calls and results`
    );
  }

  applySystemPrompt(prompt: string, tools: ToolDefinition[] = []): void {
    this.systemPrompt = prompt;
    this.nativeTools = openAiTools(tools);
    this.nativeToolChars =
      this.nativeTools.length > 0 ? JSON.stringify(this.nativeTools).length : 0;
    this.toolServers = new Map(
      tools.map((tool) => [tool.name, tool.serverName ?? "filesystem"])
    );
  }
}
