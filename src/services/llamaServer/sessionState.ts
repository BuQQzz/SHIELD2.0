/**
 * What a llama-server session holds: the first layer of LlamaServerProvider
 * (see its header for the others). Its fields and the views of them that
 * every layer uses.
 */

import type { ChildProcess } from "child_process";
import type { ThinkingLevel } from "../../config/thinking.js";
import type {
  ServerPlacement,
  SpeculativeDecoding,
} from "../../config/models.js";
import type { OpenAiTool } from "./nativeCalls.js";
import { nativeHistory, withoutBlankReplies } from "./nativeHistory.js";
import type { RequestCost } from "../remote/cost.js";
import type {
  GatewayPosture,
  RemoteEndpoint,
} from "../remote/remoteEndpoint.js";
import type { RescueAction } from "./rescue.js";
import {
  CAPSULE_SHARE,
  renderCapsule,
  type Capsule,
  type SavedCapsule,
} from "../taskCapsule.js";
import type {
  ChatMessage,
  ChatOptions,
  GenerationStats,
} from "../chatTypes.js";
import { asWire, withRequestThinking } from "./requestThinking.js";
import type { Flight } from "./chatAttempt.js";
import { hasEnded } from "./serverExit.js";
import type { LlamaServerProvider } from "../LlamaServerProvider.js";

export interface ServerLoadOptions {
  modelPath: string;
  contextSize: number;
  systemPrompt: string;
  /** Where the server's PID is recorded, so a crash does not orphan it */
  pidFile?: string;
  /** A fixed placement instead of `--fit` (catalog serverPlacement) */
  placement?: ServerPlacement;
  /** Sent as reasoning_effort when the reply thinks (catalog reasoningEffort) */
  reasoningEffort?: string;
  /** Most thinking tokens per reply (catalog reasoningBudget) */
  reasoningBudget?: number;
  /** Sent as presence_penalty with every request (catalog presencePenalty) */
  presencePenalty?: number;
  /** How the server drafts ahead (catalog speculative); ngram-mod when unset */
  speculative?: SpeculativeDecoding;
  /** `--min-p`, the server's default for requests (catalog sampling.minP) */
  minP?: number;
}

export abstract class SessionState {
  protected process: ChildProcess | null = null;
  /**
   * Set when this provider talks to a hosted model rather than a server of
   * its own: the chat, summaries and stall handling are the same, the
   * requests go to the provider (remote/remoteEndpoint.ts).
   */
  protected remote: RemoteEndpoint | null = null;
  /** The hosted model this session talks to; a fork's is its parent's */
  protected get endpoint(): RemoteEndpoint | null {
    return this.parent ? this.parent.endpoint : this.remote;
  }
  /** How the provider said the last request was served (hosted models only) */
  protected lastServedBy: GatewayPosture | null = null;
  /** The user's thinking level for the loaded model (config/thinking.ts); agents use the main session's */
  protected thinkingLevel: ThinkingLevel = "default";
  /**
   * What hosted requests outside the chat's own (summaries, titles) cost
   * since the last reply's stats: added to the next one's
   */
  protected unreportedCost = { charged: 0, listed: 0 };
  protected ownBaseUrl = "";
  /** A forked session follows its parent's server, also across a restart */
  protected get baseUrl(): string {
    return this.parent ? this.parent.baseUrl : this.ownBaseUrl;
  }
  protected set baseUrl(url: string) {
    this.ownBaseUrl = url;
  }
  /** What the server was started with, to start it again (restartServer) */
  protected loadOptions: ServerLoadOptions | null = null;
  protected restarting: Promise<void> | null = null;
  /** The request in progress on this server (Flight); on the root only */
  protected inFlight: Flight | null = null;
  /** Set by rescue() on the session whose request it cut off */
  protected rescueAction: RescueAction | null = null;
  protected rescueController: AbortController | null = null;
  protected contextSize = 0;
  /** reasoning_effort for replies that think (ServerLoadOptions) */
  protected reasoningEffort: string | undefined;
  /** presence_penalty for every request (ServerLoadOptions) */
  protected presencePenalty: number | undefined;
  /**
   * Tools sent as native function definitions, for a model whose catalog
   * sets nativeToolCalls (llamaServer/nativeCalls.ts); empty otherwise.
   * A forked session gets its agent role's own (`fork`'s `tools`).
   */
  protected nativeTools: OpenAiTool[] = [];
  /**
   * Their definitions' length: sent with every request, outside the
   * messages, so counted in the window apart from them. Left out, a
   * history just summarised was taken to have ~1,200 more tokens of room
   * than it had, and the next request was refused for being over the
   * window (9,351 of 8,192 tokens, Qwen3.8 27B, 2026-11-05)
   */
  protected nativeToolChars = 0;
  /** True while a request refused for its length is being sent again */
  protected refitting = false;
  /** True while a reply that repeated the last one is being asked again */
  protected varying = false;
  protected toolServers = new Map<string, string>();
  protected trainContextSize = 0;
  protected systemPrompt = "You are a helpful AI assistant.";
  protected history: ChatMessage[] = [];
  /** What the turns summarised out of the history held (taskCapsule) */
  protected capsule: Capsule | null = null;
  /** Model-history entries represented by the current capsule, across cuts */
  protected capsuleReplacedEntries = 0;
  /**
   * The capsule a restored chat saved and its exact model history; used
   * instead of writing another summary of the same turns.
   */
  protected savedCapsule: {
    capsule: Capsule;
    modelHistory: ChatMessage[];
    start: number;
    replacedEntries: number;
  } | null = null;
  /** The capsule as the last request left it, if it wrote one; for the chat */
  protected lastSummary: string | null = null;
  /** The same capsule for the chat to save and restore from */
  protected lastCapsule: SavedCapsule | null = null;
  /** Prompt + reply tokens of the last request: how full the window is */
  protected lastContextTokens = 0;
  protected abortController: AbortController | null = null;
  protected lastStats: GenerationStats | null = null;
  protected logTail: string[] = [];
  /**
   * The server said it ran out of GPU memory; a crash report can be longer
   * than the log kept above
   */
  protected gpuFull = false;
  protected pidFile: string | undefined;
  /** Set on a session forked from a running server; it never owns the process */
  protected parent: LlamaServerProvider | null = null;
  /**
   * A sub-agent's session never clears or summarises its history: that is
   * lossy, and it keeps the window under the checkpoint where the agent
   * would hand its work over instead. The agent checkpoints before the
   * window fills (src/agents).
   */
  protected keepWholeHistory = false;
  /**
   * Replies before this index of the history send no thinking: moved only
   * when the history is cleared or summarised (withRequestThinking)
   */
  protected thoughtFloor = 0;

  /** Sends a message; LlamaServerProvider's */
  abstract chat(
    message: string,
    options?: ChatOptions,
    restarts?: number
  ): Promise<string>;

  isRunning(): boolean {
    if (this.parent) return this.parent.isRunning();
    if (this.remote) return true;
    return this.process !== null && !hasEnded(this.process);
  }

  /**
   * Tokens the last request used (prompt and reply, as the server counted
   * them) against the window. Free, unlike getContextUsage, which asks the
   * server to render and tokenise the chat.
   */
  getMeasuredContext(): { used: number; size: number } {
    return { used: this.lastContextTokens, size: this.contextSize };
  }

  getContextSize(): number {
    return this.contextSize;
  }

  setThinkingLevel(level: ThinkingLevel): void {
    this.thinkingLevel = level;
  }

  /** The main session a forked one (an agent's) belongs to */
  protected root(): LlamaServerProvider {
    // Only LlamaServerProvider is ever made: every layer below it is abstract
    return this.parent
      ? this.parent.root()
      : (this as unknown as LlamaServerProvider);
  }

  /** The session whose server this one uses: its parent, or itself */
  protected owner(): LlamaServerProvider {
    return this.parent ?? (this as unknown as LlamaServerProvider);
  }

  protected addUnreportedCost(cost: RequestCost): void {
    this.unreportedCost.charged += cost.charged;
    this.unreportedCost.listed += cost.listed ?? 0;
  }

  /** How the provider said the last request was served; null for a local server */
  getLastServedBy(): GatewayPosture | null {
    return this.lastServedBy;
  }

  /** The capsule within its share of the window */
  protected capsuleText(): string {
    return this.capsule
      ? renderCapsule(this.capsule, this.contextSize * CAPSULE_SHARE * 3)
      : "";
  }

  /**
   * The system prompt, then the capsule. The capsule goes in the system
   * message because a message of its own before the kept turns would
   * break the user/assistant alternation strict chat templates require.
   */
  protected systemContent(): string {
    return this.capsule
      ? `${this.systemPrompt}\n\n${this.capsuleText()}`
      : this.systemPrompt;
  }

  /**
   * With native calls, the turns in the template's own form (nativeHistory).
   * The thinking of each reply since the user's latest message goes back as
   * `reasoning_content` (withRequestThinking).
   */
  protected messages(extra?: ChatMessage) {
    const turns = withoutBlankReplies(
      withRequestThinking(
        [...this.history, ...(extra ? [extra] : [])],
        this.thoughtFloor
      )
    );
    const wire =
      this.nativeTools.length > 0
        ? nativeHistory(
            turns,
            // Hosted: only calls to the tools this request declares
            this.endpoint
              ? new Set(this.nativeTools.map((tool) => tool.function.name))
              : undefined
          )
        : turns;
    return [
      { role: "system", content: this.systemContent() },
      ...wire.map(asWire),
    ];
  }

  /** Before a request has measured it: ~3 characters per token */
  protected estimateTokens(): number {
    return (
      (this.systemContent().length +
        this.nativeToolChars +
        withRequestThinking(this.history, this.thoughtFloor).reduce(
          (n, m) => n + m.content.length + (m.reasoning?.length ?? 0),
          0
        )) /
      3
    );
  }

  /** Characters in the history, to measure what a clearing freed */
  protected historyChars(): number {
    return withRequestThinking(this.history, this.thoughtFloor).reduce(
      (sum, entry) =>
        sum + entry.content.length + (entry.reasoning?.length ?? 0),
      0
    );
  }

  stopGeneration(): void {
    this.abortController?.abort();
  }

  getLastStats(): GenerationStats | null {
    return this.lastStats;
  }

  /** The capsule, if the last request had to write one to make room */
  getLastSummary(): string | null {
    return this.lastSummary;
  }

  /** The same capsule as the chat saves it, to restore from */
  getLastCapsule(): SavedCapsule | null {
    return this.lastCapsule;
  }
}
