/**
 * A SHIELD-managed llama-server (main process only)
 *
 * Runs models that need placement node-llama-cpp cannot do - for MoE models,
 * experts in system RAM with attention and the KV cache on the GPU. SHIELD
 * starts the server on a free localhost port, keeps the chat history itself
 * (the server is stateless per request) and streams replies over the
 * OpenAI-compatible API.
 */

import { execFileSync, spawn, type ChildProcess } from "child_process";
import fs from "fs";
import net from "net";
import {
  breakDownContext,
  type ContextBreakdown,
  type HistoryItem,
} from "./contextBreakdown.js";
import { cleanTitle, titleFromMessage } from "./titleGenerator.js";
import {
  buildServerArgs,
  serverEnv,
  defaultThreads,
  findLlamaServer,
  readServerHelp,
  resolveSpeculative,
} from "./llamaServer/launch.js";
import {
  chunkProgress,
  deltaThought,
  SseParser,
  type ChatStreamChunk,
} from "./llamaServer/sse.js";
import { effortFor, type ThinkingLevel } from "../config/thinking.js";
import {
  HOSTED_REPEAT_TIMES,
  HOSTED_REPEAT_WINDOW,
  RepetitionWatch,
} from "./llamaServer/repetition.js";
import { unswallowQwenCalls } from "../handlers/toolCallParsing.js";
import {
  NativeCallWriter,
  RESULT_FRAMING,
  openAiTools,
  type OpenAiTool,
  type ToolCallDelta,
} from "./llamaServer/nativeCalls.js";
import {
  nativeHistory,
  withoutBlankReplies,
  type WireMessage,
} from "./llamaServer/nativeHistory.js";
import { isToolResultTurn } from "./contextBreakdown.js";
import { requestCost, type RequestCost, type Usage } from "./remote/cost.js";
import {
  callDropped,
  callLost,
  cutCallStart,
  hostedOverflow,
} from "./remote/replyLimits.js";
import {
  isRetryableStatus,
  nextRetryDelay,
  parseRetryAfter,
  ProviderBusyError,
  retryKind,
  retryReason,
  waitOrAbort,
  type RetryKind,
} from "./remote/providerRetry.js";
import type { ToolDefinition } from "../types/prompts.js";
import {
  adaptRequestBody,
  checkPosture,
  completionsUrl,
  describeHttpError,
  markOverthinks,
  markThinksAnyway,
  overthinks,
  requestHeaders,
  thinksAnyway,
  type GatewayPosture,
  type RemoteEndpoint,
} from "./remote/remoteEndpoint.js";
import {
  NUDGE_NOTE,
  EMPTY_REPLY_NOTE,
  THOUGHT_OUT_NOTE,
  CUT_CALL_NOTE,
  LOST_CALL_NOTE,
  type RequestStatus,
  type RescueAction,
} from "./llamaServer/rescue.js";
import {
  CLEAR_TO,
  clearingWorthIt,
  mustCompactAt,
  COMPACT_AT,
  compactHistory,
  compactStaleReads,
  stripRemovalNotes,
  shouldCompact,
} from "./historyCompaction.js";
import {
  CAPSULE_SHARE,
  keepCharsFor,
  latestExchange,
  NOTE_MAX_TOKENS,
  HOSTED_NOTE_MAX_TOKENS,
  noteRequest,
  renderCapsule,
  restoreHistory,
  summariseOldest,
  type Capsule,
  type SavedCapsule,
  type SavedMessage,
} from "./taskCapsule.js";
import type { ServerPlacement, SpeculativeDecoding } from "../config/models.js";
import type {
  ChatMessage,
  ChatOptions,
  ChatProgress,
  ContextUsage,
  GenerationStats,
} from "./chatTypes.js";

/** Loading a 17 GB model into RAM plus fitting takes ~20 s; allow for slow disks */
const STARTUP_TIMEOUT_MS = 5 * 60_000;
/** Recent server output, shown when it fails to start */
const LOG_TAIL_LINES = 40;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        typeof address === "object" && address
          ? resolve(address.port)
          : reject(new Error("No free port"))
      );
    });
  });
}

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

/**
 * No progress from the server for this long means it has hung: the stream
 * reports each token, and the prompt as it is read. Bytes alone are not
 * progress: a hung Bonsai 27B server (main thread at 100%, 1,971 tokens
 * decoded and no more) still sent a few bytes now and then, which kept a
 * byte-based timer from ever firing. An earlier hang sat 45 minutes with
 * the whole team run waiting on it (2026-10-21).
 */
export const STALL_MS = 5 * 60 * 1000;

/**
 * The same for a hosted model. One that keeps its thinking to itself sends
 * nothing while it thinks, and at a high setting may think past 5 minutes:
 * given up on, that is a model at work called frozen. A dead connection
 * still ends; the chat offers "Ask again" at 5 minutes (HOSTED_QUIET_MS).
 */
/**
 * Thinking past this in a reply asked for none: the model does not take
 * "none" (DeepSeek V4.1 Flash streams nothing at all then)
 */
const THOUGHT_DESPITE_OFF_CHARS = 1000;

export const HOSTED_STALL_MS = 10 * 60 * 1000;

/**
 * The fewest tokens a chat reply gets, whatever Max Tokens says. Bonsai
 * 27B's thought counts against the limit: at the default 2,048 it thought
 * until the limit and wrote no answer, or was cut off partway through a
 * write_file and failed the same call three times (2026-10-27). Without
 * thinking too: sent again with thinking off (its thought went in circles),
 * a 9.6k-character write_file stopped at exactly 2,048 tokens (2026-10-28).
 * A ceiling, not a target: a short answer still ends when it is done.
 */
export const MIN_REPLY_TOKENS = 8192;

/** Where a hosted model's history is tidied, whatever its window (tidySize) */
export const HOSTED_TIDY_TOKENS = 128_000;

/**
 * The least a hosted reply may be. Its thinking counts against max_tokens:
 * deepseek-v4.1-flash-1017 thought for all 8,192 tokens, twice, and wrote
 * nothing (2026-11-16). A ceiling, so a short reply costs no more.
 */
export const HOSTED_MIN_REPLY_TOKENS = 32_768;

/**
 * SHIELD_HOSTED_MAX_TOKENS=<n>: a hosted reply's limit for test runs, to
 * see a reply cut at the limit handled live. Off by default.
 */
function testReplyLimit(): number | undefined {
  return testNumber("SHIELD_HOSTED_MAX_TOKENS");
}

/**
 * SHIELD_HOSTED_WINDOW=<n>: a hosted model's window for test runs, so a
 * long task summarises several times. Off by default.
 */
function testWindow(): number | undefined {
  return testNumber("SHIELD_HOSTED_WINDOW");
}

function testNumber(name: string): number | undefined {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

/** A request sent again without its reasoning setting, which the provider refused */
const REASONING_REFUSED = new Error("reasoning setting refused");

/**
 * SHIELD's memory notes (src/config/memoryNotes.ts), set by the main
 * process: the project's notes the summary note request asks about, and
 * what is done with the note once written (electron/ipc/memoryHandlers.ts)
 */
export interface MemoryHooks {
  notesToCheck: () => Promise<{ id: string; text: string }[]>;
  onNote: (note: string, checked: { id: string; text: string }[]) => void;
}

let memoryHooks: MemoryHooks | null = null;

export function setMemoryHooks(hooks: MemoryHooks | null): void {
  memoryHooks = hooks;
}

/**
 * Whether memory may go to a hosted model (ProviderStore.sharesMemory),
 * asked when a summary is written so a change in Settings counts at once.
 * Unset, no hosted model gets it.
 */
let memorySharing: ((providerId: string, model: string) => boolean) | null =
  null;

export function setMemorySharing(
  check: ((providerId: string, model: string) => boolean) | null
): void {
  memorySharing = check;
}

/**
 * Most of the window the system prompt and tools may take, leaving the
 * rest for the conversation and a reply
 */
export const FIXED_PART_SHARE = 0.5;

/** The error when the tools alone leave too little room */
export function toolsTooLargeMessage(
  fixedTokens: number,
  contextSize: number
): string {
  return `The tools of your connected services leave too little room: with SHIELD's instructions they take about ${fixedTokens.toLocaleString()} of the model's ${contextSize.toLocaleString()}-token window. Switch some tools or services off on the Plugins page, then send the message again.`;
}

/** What launch.ts adds to a thought cut at the budget, not the model's own */
const BUDGET_NOTE =
  /\s*Thinking budget reached\. Act now on what I have worked out\.\s*$/;

/**
 * Thinking sent back within one request, at most (~6K tokens of a 32K
 * window): two thoughts at Bonsai 2's 2,560-token budget (~10K characters
 * each). 12,000 held one, so every round started a new set
 */
export const THINKING_CHARS = 20_000;

/** A reply's thinking as it is kept: without the budget note, trimmed */
export function keptThinking(thinking: string): string {
  return thinking.replace(BUDGET_NOTE, "").trim();
}

/**
 * The turns with thinking kept only on replies since the user's latest
 * message (tool results do not count as one), and from `floor` on. Within
 * a request the model sees what it already worked out; Bonsai 2's template
 * keeps it there ("supports preserving reasoning"). Without it, in g24 step
 * 16 the model started over on what the user meant in each of ~10 rounds,
 * each cut at its 1,536-token budget, and the step timed out (2026-11-11).
 * Older requests' thinking is left out, as the template itself would.
 *
 * What was sent stays as it was until `floor` moves, so the server's prompt
 * cache holds: the provider moves it (thoughtFloor) only when it clears or
 * summarises the history, which makes the server read again from there
 * anyway. Dropping thoughts on their own, a set at a time once 20,000
 * characters filled, broke the cache by itself: in g44 step 17 a 7.6K-token
 * re-read followed a request that cleared nothing (2026-11-14). Keeping the
 * oldest only (7be91de) held the first six thoughts of g26 step 16 for its
 * last 27 rounds, including a first reading the model had moved past; it
 * went "back and forth" and timed out (2026-11-11)
 */
export function withRequestThinking(
  turns: ChatMessage[],
  floor = 0
): ChatMessage[] {
  const keep = keptThoughts(turns, floor);
  return turns.map((turn, i) => {
    if (!turn.reasoning || keep.has(i)) return turn;
    const { reasoning: _dropped, ...rest } = turn;
    return rest;
  });
}

/** The indexes of the replies whose thinking is sent (withRequestThinking) */
function keptThoughts(turns: ChatMessage[], floor: number): Set<number> {
  let start = turns.length;
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i]!;
    if (turn.role === "user" && !isToolResultTurn(turn.content)) {
      start = i;
      break;
    }
  }
  if (start === turns.length) start = 0;
  const keep = new Set<number>();
  for (let i = Math.max(start + 1, floor); i < turns.length; i++) {
    const thought = turns[i]!.reasoning;
    if (!thought || thought.length > THINKING_CHARS) continue;
    // Nor the thought behind a call that failed: kept, its plan outweighed
    // the error. In kt-fix2 Bonsai 2 read a misspelled file name and sent
    // the same read three more times (2026-11-11)
    if (/<error>|already failed in this turn/.test(turns[i + 1]?.content ?? ""))
      continue;
    keep.add(i);
  }
  return keep;
}

/**
 * Where thinking starts being sent once the history is cleared or
 * summarised: the newest thoughts that fit in THINKING_CHARS (~6K tokens
 * of a 32K window, two thoughts at Bonsai 2's 2,560-token budget).
 */
export function thoughtFloorFor(turns: ChatMessage[], floor = 0): number {
  const keep = [...keptThoughts(turns, floor)].sort((a, b) => b - a);
  let total = 0;
  for (const i of keep) {
    total += turns[i]!.reasoning!.length;
    if (total > THINKING_CHARS) return i + 1;
  }
  return floor;
}

/**
 * The note request: the chat's last prompt and reply as they were sent
 * (same system message, tools, native turns and thinking), then the note
 * request. The server then reads only the note request: its saved state
 * from the last reply covers the rest. Two things cost a full read before
 * (g32, all 5 notes, 8-12K tokens and 20-27 s each, 2026-11-11): the note
 * request was sent without the tools, so its prompt differed from the
 * start, and it was sent the history already cleared and cut to the older
 * turns. A matching prefix alone is not enough with Bonsai 2: the server
 * resumes only from a saved state (end of an earlier request), and the cut
 * between older and newer turns is not one; matched to the cut, it re-read
 * 3,450 of 3,823 tokens. The template's thinking-off prompt changes only
 * the end, where the reply starts, as long as the chat's reasoning effort
 * adds no line to the system message (medium, as Bonsai 2's catalog entry
 * sets; xhigh and low do). tool_choice "none": a note, not a tool call.
 */
export function noteBody(
  system: string,
  turns: ChatMessage[],
  nextMessage: string,
  tools: unknown[],
  thoughtFloor = 0,
  remembered: string[] = [],
  longTask = false
): { messages: unknown[]; tools?: unknown[]; tool_choice?: "none" } {
  const kept = withRequestThinking(turns, thoughtFloor);
  const wire = tools.length > 0 ? nativeHistory(kept) : kept;
  return {
    messages: [
      { role: "system", content: system },
      ...wire.map(asWire),
      {
        role: "user",
        content: noteRequest(nextMessage, remembered, longTask),
      },
    ],
    ...(tools.length > 0 ? { tools, tool_choice: "none" as const } : {}),
  };
}

/** A message as the server reads it: thinking as reasoning_content */
function asWire(
  message: WireMessage
):
  | WireMessage
  | (Omit<WireMessage, "reasoning"> & { reasoning_content: string }) {
  if (!("reasoning" in message) || !message.reasoning) return message;
  const { reasoning, ...rest } = message;
  return { ...rest, reasoning_content: reasoning };
}

/** max_tokens for a chat request: the setting, raised to MIN_REPLY_TOKENS */
export function replyTokenLimit(maxTokens: number | undefined): number {
  return Math.max(maxTokens ?? 512, MIN_REPLY_TOKENS);
}

/**
 * How much of the window the next request starts from: this prompt plus
 * the reply as it stays in the history. Thought is in completion_tokens
 * but is not sent back, and counted it made a thinking reply look up to
 * 20% of the window larger than it was: Bonsai 2 27B at 24k cleared on
 * consecutive rounds, each clearing a 10k-token re-read (2026-10-29).
 * The visible reply is estimated at ~3 characters per token.
 */
export function nextPromptTokens(
  usage: { prompt_tokens: number; completion_tokens: number },
  reply: string
): number {
  return (
    usage.prompt_tokens +
    Math.min(usage.completion_tokens, Math.ceil(reply.length / 3))
  );
}

/** Thrown to end a request refused as over the window, so room is made */
const REFIT = new Error("prompt over the window");

/**
 * The prompt's size in tokens when llama-server refused it for being over
 * the window, from its error body; null for any other error
 */
export function overflowedPrompt(errorBody: string): number | null {
  try {
    const { error } = JSON.parse(errorBody) as {
      error?: { type?: string; n_prompt_tokens?: number };
    };
    return error?.type === "exceed_context_size_error" &&
      typeof error.n_prompt_tokens === "number"
      ? error.n_prompt_tokens
      : null;
  } catch {
    return null;
  }
}

/**
 * SHIELD_SERVER_LOG=<file>: llama-server's output and SHIELD's notes on its
 * requests, timestamped and appended there. Off by default; for finding the
 * hang, whose server output was otherwise only an in-memory tail.
 */
function appendServerLog(line: string): void {
  const file = process.env.SHIELD_SERVER_LOG;
  if (!file) return;
  try {
    fs.appendFileSync(file, `${new Date().toISOString()} ${line}\n`);
  } catch {
    // A diagnostic only: never fail a reply over it
  }
}

/**
 * SHIELD_THOUGHT_LOG=<file>: each request's thinking and reply, one JSON line
 * per request. Off by default; for test runs that study how the model
 * decided, since its thinking is otherwise shown live and never kept.
 */
function appendThoughtLog(entry: Record<string, unknown>): void {
  const file = process.env.SHIELD_THOUGHT_LOG;
  if (!file) return;
  try {
    fs.appendFileSync(
      file,
      `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`
    );
  } catch {
    // A diagnostic only: never fail a reply over it
  }
}

/**
 * For the server log when a request stalls: the exact request, so it can be
 * sent again to a fresh server (with speculation on and off), and what each
 * llama-server thread is doing. The 2026-10-21 hangs spun one thread at
 * 100% CPU.
 */
function logStallDetails(requestBody: object): void {
  const file = process.env.SHIELD_SERVER_LOG;
  if (!file) return;
  const saved = `${file}.stall-${Date.now()}.json`;
  try {
    fs.writeFileSync(saved, JSON.stringify(requestBody, null, 1));
    appendServerLog(`[SHIELD] the stalled request was saved to ${saved}`);
  } catch {
    // A diagnostic only
  }
  if (process.platform === "win32") return;
  try {
    const threads = execFileSync(
      "ps",
      ["-C", "llama-server", "-L", "-o", "pid,tid,pcpu,stat,wchan:24"],
      { encoding: "utf8", timeout: 3000 }
    );
    appendServerLog(`[SHIELD] llama-server threads:\n${threads.trimEnd()}`);
  } catch (error) {
    appendServerLog(
      `[SHIELD] llama-server threads unreadable (${(error as Error).message})`
    );
  }
}

export class LlamaServerProvider {
  private process: ChildProcess | null = null;
  /**
   * Set when this provider talks to a hosted model rather than a server of
   * its own: the chat, summaries and stall handling are the same, the
   * requests go to the provider (remote/remoteEndpoint.ts).
   */
  private remote: RemoteEndpoint | null = null;
  /** The hosted model this session talks to; a fork's is its parent's */
  private get endpoint(): RemoteEndpoint | null {
    return this.parent ? this.parent.endpoint : this.remote;
  }
  /** How the provider said the last request was served (hosted models only) */
  private lastServedBy: GatewayPosture | null = null;
  /** The user's thinking level for the loaded model (config/thinking.ts); agents use the main session's */
  private thinkingLevel: ThinkingLevel = "default";
  /**
   * What hosted requests outside the chat's own (summaries, titles) cost
   * since the last reply's stats: added to the next one's
   */
  private unreportedCost = { charged: 0, listed: 0 };
  private ownBaseUrl = "";
  /** A forked session follows its parent's server, also across a restart */
  private get baseUrl(): string {
    return this.parent ? this.parent.baseUrl : this.ownBaseUrl;
  }
  private set baseUrl(url: string) {
    this.ownBaseUrl = url;
  }
  /** What the server was started with, to start it again (restartServer) */
  private loadOptions: ServerLoadOptions | null = null;
  private restarting: Promise<void> | null = null;
  /**
   * The request in progress on this server, of whichever session: the server
   * has one slot, so there is at most one (rescue.ts). On the root only.
   */
  private inFlight: {
    session: LlamaServerProvider;
    startedAt: number;
    lastProgressAt: number;
    phase: RequestStatus["phase"];
  } | null = null;
  /** Set by rescue() on the session whose request it cut off */
  private rescueAction: RescueAction | null = null;
  private rescueController: AbortController | null = null;
  private contextSize = 0;
  /** reasoning_effort for replies that think (ServerLoadOptions) */
  private reasoningEffort: string | undefined;
  /** presence_penalty for every request (ServerLoadOptions) */
  private presencePenalty: number | undefined;
  /**
   * Tools sent as native function definitions, for a model whose catalog
   * sets nativeToolCalls (llamaServer/nativeCalls.ts); empty otherwise.
   * A forked session gets its agent role's own (`fork`'s `tools`).
   */
  private nativeTools: OpenAiTool[] = [];
  /**
   * Their definitions' length: sent with every request, outside the
   * messages, so counted in the window apart from them. Left out, a
   * history just summarised was taken to have ~1,200 more tokens of room
   * than it had, and the next request was refused for being over the
   * window (9,351 of 8,192 tokens, Qwen3.8 27B, 2026-11-05)
   */
  private nativeToolChars = 0;
  /** True while a request refused for its length is being sent again */
  private refitting = false;
  /** True while a reply that repeated the last one is being asked again */
  private varying = false;
  private toolServers = new Map<string, string>();
  private trainContextSize = 0;
  private systemPrompt = "You are a helpful AI assistant.";
  private history: ChatMessage[] = [];
  /** What the turns summarised out of the history held (taskCapsule) */
  private capsule: Capsule | null = null;
  /** Model-history entries represented by the current capsule, across cuts */
  private capsuleReplacedEntries = 0;
  /**
   * The capsule a restored chat saved and its exact model history; used
   * instead of writing another summary of the same turns.
   */
  private savedCapsule: {
    capsule: Capsule;
    modelHistory: ChatMessage[];
    start: number;
    replacedEntries: number;
  } | null = null;
  /** The capsule as the last request left it, if it wrote one; for the chat */
  private lastSummary: string | null = null;
  /** The same capsule for the chat to save and restore from */
  private lastCapsule: SavedCapsule | null = null;
  /** Prompt + reply tokens of the last request: how full the window is */
  private lastContextTokens = 0;
  private abortController: AbortController | null = null;
  private lastStats: GenerationStats | null = null;
  private logTail: string[] = [];
  private pidFile: string | undefined;
  /** Set on a session forked from a running server; it never owns the process */
  private parent: LlamaServerProvider | null = null;
  /**
   * A sub-agent's session never clears or summarises its history: that is
   * lossy, and it keeps the window under the checkpoint where the agent
   * would hand its work over instead. The agent checkpoints before the
   * window fills (src/agents).
   */
  private keepWholeHistory = false;
  /**
   * Replies before this index of the history send no thinking: moved only
   * when the history is cleared or summarised (withRequestThinking)
   */
  private thoughtFloor = 0;

  isRunning(): boolean {
    if (this.parent) return this.parent.isRunning();
    if (this.remote) return true;
    return this.process !== null && this.process.exitCode === null;
  }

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

  /**
   * Start the server for a model; resolves once it answers /health.
   * Stops any server this provider already runs.
   */
  async load(options: ServerLoadOptions): Promise<void> {
    if (this.parent) throw new Error("A forked session cannot start a server");
    await this.stop();

    const binary = findLlamaServer();
    if (!binary) {
      throw new Error(
        `${process.platform === "win32" ? "llama-server.exe" : "llama-server"} was not found. ` +
          "Install it from Settings › Runtime, or set SHIELD_LLAMA_SERVER to a llama.cpp build with --fit."
      );
    }

    this.systemPrompt = options.systemPrompt;
    this.reasoningEffort = options.reasoningEffort;
    this.presencePenalty = options.presencePenalty;
    this.history = [];
    this.thoughtFloor = 0;
    this.capsule = null;
    this.capsuleReplacedEntries = 0;
    this.savedCapsule = null;
    this.loadOptions = options;
    await this.start(binary, options);
  }

  /**
   * Use a hosted model instead of starting a server. Nothing runs on this
   * machine; the window is the model's, and the chat is managed against it
   * as it is for a local server.
   */
  async attach(endpoint: RemoteEndpoint, systemPrompt: string): Promise<void> {
    if (this.parent) throw new Error("A forked session cannot attach");
    await this.stop();

    this.remote = endpoint;
    this.loadOptions = null;
    this.contextSize = testWindow() ?? endpoint.contextSize;
    this.trainContextSize = this.contextSize;
    this.systemPrompt = systemPrompt;
    this.history = [];
    this.thoughtFloor = 0;
    this.capsule = null;
    this.capsuleReplacedEntries = 0;
    this.savedCapsule = null;
    this.lastServedBy = null;
    console.log(
      `[Remote] Using ${endpoint.model} on ${endpoint.providerName}, ` +
        `context ${endpoint.contextSize}` +
        (endpoint.requireZdr ? ", zero data retention required" : "")
    );
  }

  /** Spawn the server and wait until it answers; the chat is left as it is */
  private async start(
    binary: string,
    options: ServerLoadOptions
  ): Promise<void> {
    const port = await freePort();
    // Only a build that lists an option gets it (readServerHelp)
    const { speculative, note } = resolveSpeculative(
      options.speculative,
      options.speculative?.type === "draft-mtp"
        ? await readServerHelp(binary)
        : null
    );
    if (note) console.warn(`[LlamaServer] ${note}`);
    const args = buildServerArgs({
      modelPath: options.modelPath,
      contextSize: options.contextSize,
      port,
      threads: defaultThreads(),
      speculative,
      placement: options.placement,
      reasoningBudget: options.reasoningBudget,
      minP: options.minP,
    });
    console.log(`[LlamaServer] Starting ${binary} ${args.join(" ")}`);

    this.logTail = [];
    // Never `detached`: on Windows libuv puts attached children in a job
    // object that kills them when SHIELD's main process dies, even from a
    // crash or Task Manager (verified 2026-09-24). That is what keeps a
    // hard-killed SHIELD from leaving ~22 GB committed to an orphaned server.
    const child = spawn(binary, args, {
      windowsHide: true,
      env: serverEnv(options.placement),
    });
    this.process = child;
    this.baseUrl = `http://127.0.0.1:${port}`;
    this.pidFile = options.pidFile;
    if (this.pidFile && child.pid) {
      fs.writeFileSync(this.pidFile, String(child.pid));
    }

    const record = (data: Buffer) => {
      for (const line of data.toString().split(/\r?\n/)) {
        if (!line.trim()) continue;
        appendServerLog(line);
        this.logTail.push(line);
        if (this.logTail.length > LOG_TAIL_LINES) this.logTail.shift();
      }
    };
    child.stdout?.on("data", record);
    child.stderr?.on("data", record);

    try {
      await this.waitUntilReady(child);
    } catch (error) {
      await this.stop();
      throw error;
    }

    const props = (await this.get("/props")) as {
      default_generation_settings?: { n_ctx?: number };
    };
    this.contextSize =
      props.default_generation_settings?.n_ctx ?? options.contextSize;
    const models = (await this.get("/v1/models")) as {
      data?: { meta?: { n_ctx_train?: number } }[];
    };
    this.trainContextSize =
      models.data?.[0]?.meta?.n_ctx_train ?? this.contextSize;
    console.log(
      `[LlamaServer] Ready on port ${port}, context ${this.contextSize}`
    );
  }

  private async waitUntilReady(child: ChildProcess): Promise<void> {
    const started = Date.now();
    while (Date.now() - started < STARTUP_TIMEOUT_MS) {
      if (child.exitCode !== null) {
        throw new Error(
          `llama-server exited during startup (code ${child.exitCode}):\n` +
            this.logTail.slice(-8).join("\n")
        );
      }
      try {
        const response = await fetch(`${this.baseUrl}/health`);
        if (response.ok) return;
      } catch {
        // Not listening yet
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error("llama-server did not become ready in time");
  }

  /** Stop the server and free its VRAM and RAM */
  async stop(): Promise<void> {
    this.abortController?.abort();
    if (this.parent) return;
    this.remote = null;
    const child = this.process;
    this.process = null;
    this.contextSize = 0;
    if (!child || child.exitCode !== null) return;

    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 5000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
      child.kill();
    });
    if (this.pidFile) fs.rmSync(this.pidFile, { force: true });
    console.log("[LlamaServer] Stopped");
  }

  /** Synchronous last resort for process exit, when awaiting is impossible */
  killNow(): void {
    if (this.parent) return;
    if (this.process && this.process.exitCode === null) this.process.kill();
    if (this.pidFile) fs.rmSync(this.pidFile, { force: true });
  }

  /**
   * Kill the server and start it again on the same model, keeping every
   * session's chat: for a server that froze mid-reply (rescue.ts). A second
   * caller waits for the restart already under way.
   */
  async restartServer(): Promise<void> {
    if (this.parent) return this.parent.restartServer();
    // A hosted model has no process to restart: the message is sent again
    if (this.remote) return;
    if (this.restarting) return this.restarting;
    const options = this.loadOptions;
    const binary = findLlamaServer();
    if (!options || !binary) {
      throw new Error("No model loaded. Call loadModel() first");
    }
    this.restarting = (async () => {
      console.log("[LlamaServer] Restarting the server");
      appendServerLog("[SHIELD] restarting llama-server");
      const child = this.process;
      this.process = null;
      if (child && child.exitCode === null) {
        await new Promise<void>((resolve) => {
          // A frozen decode loop may never act on SIGTERM
          const force = setTimeout(() => child.kill("SIGKILL"), 3000);
          child.once("exit", () => {
            clearTimeout(force);
            resolve();
          });
          child.kill();
        });
      }
      await this.start(binary, options);
    })().finally(() => {
      this.restarting = null;
    });
    return this.restarting;
  }

  /**
   * Cut off the request in progress, of whichever session, and handle it as
   * the user chose (rescue.ts). False when nothing is running.
   */
  rescue(action: RescueAction): boolean {
    const session = (this.parent ?? this).inFlight?.session;
    if (!session?.rescueController) return false;
    // Skip ends an agent's step. The bar offered it for an agent's request;
    // by the click the orchestrator's may be the one running
    if (action === "skip" && !session.parent) return false;
    session.rescueAction = action;
    session.rescueController.abort();
    return true;
  }

  /** The request in progress on this server, for the stuck bar */
  requestStatus(): RequestStatus | null {
    const flight = (this.parent ?? this).inFlight;
    if (!flight) return null;
    const now = Date.now();
    return {
      agent: flight.session.parent !== null,
      phase: flight.phase,
      elapsedMs: now - flight.startedAt,
      idleMs: now - flight.lastProgressAt,
      ...(flight.session.endpoint ? { hosted: true } : {}),
    };
  }

  private async get(route: string): Promise<unknown> {
    const response = await fetch(`${this.baseUrl}${route}`);
    if (!response.ok) throw new Error(`${route}: HTTP ${response.status}`);
    return response.json();
  }

  private async post(route: string, body: unknown): Promise<unknown> {
    const response = await fetch(`${this.baseUrl}${route}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      throw new Error(
        `${route}: HTTP ${response.status} ${await response.text()}`
      );
    }
    return response.json();
  }

  /** Where chat completions go: this server, or the hosted provider */
  private chatUrl(): string {
    const endpoint = this.endpoint;
    return endpoint
      ? completionsUrl(endpoint)
      : `${this.baseUrl}/v1/chat/completions`;
  }

  private chatHeaders(): Record<string, string> {
    const endpoint = this.endpoint;
    return endpoint
      ? requestHeaders(endpoint)
      : { "Content-Type": "application/json" };
  }

  /** A request written for llama-server, as the endpoint takes it */
  private shape(body: Record<string, unknown>): Record<string, unknown> {
    const endpoint = this.endpoint;
    return endpoint ? adaptRequestBody(body, endpoint) : body;
  }

  /** What to call the thing that serves the chat, in an error */
  private serverName(): string {
    return this.endpoint?.providerName ?? "llama-server";
  }

  private httpError(status: number, text: string): string {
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
  private async completion(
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
    if (cost) (this.parent ? this.root() : this).addUnreportedCost(cost);
    return result;
  }

  setThinkingLevel(level: ThinkingLevel): void {
    this.thinkingLevel = level;
  }

  /** The main session a forked one (an agent's) belongs to */
  private root(): LlamaServerProvider {
    return this.parent ? this.parent.root() : this;
  }

  /**
   * A hosted request refused as over the window: the prompt's size to make
   * room from (refitFrom), or null for any other refusal. When the provider
   * gives the model's window and it is smaller than the one SHIELD knew,
   * that one is used from now on.
   */
  private hostedOverflowSize(status: number, body: string): number | null {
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
  private carryCost(final: ChatStreamChunk | null): void {
    if (!this.endpoint) return;
    const cost = requestCost(
      final?.usage as Usage | undefined,
      this.endpoint.pricing
    );
    if (cost) this.root().addUnreportedCost(cost);
  }

  private addUnreportedCost(cost: RequestCost): void {
    this.unreportedCost.charged += cost.charged;
    this.unreportedCost.listed += cost.listed ?? 0;
  }

  /** How the provider said the last request was served; null for a local server */
  getLastServedBy(): GatewayPosture | null {
    return this.lastServedBy;
  }

  /** The capsule within its share of the window */
  private capsuleText(): string {
    return this.capsule
      ? renderCapsule(this.capsule, this.contextSize * CAPSULE_SHARE * 3)
      : "";
  }

  /**
   * The system prompt, then the capsule. The capsule goes in the system
   * message because a message of its own before the kept turns would
   * break the user/assistant alternation strict chat templates require.
   */
  private systemContent(): string {
    return this.capsule
      ? `${this.systemPrompt}\n\n${this.capsuleText()}`
      : this.systemPrompt;
  }

  /**
   * With native calls, the turns in the template's own form (nativeHistory).
   * The thinking of each reply since the user's latest message goes back as
   * `reasoning_content` (withRequestThinking).
   */
  private messages(extra?: ChatMessage) {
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
  private estimateTokens(): number {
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

  /**
   * The provider failed before anything was shown (providerRetry.ts): wait
   * and send the same message again, or give up with the provider's error.
   * Stop during the wait ends the turn as Stop does.
   */
  private async retryAfterProviderFailure(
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

  /** `restarts`: times the server was restarted after a stall during this message */
  async chat(
    message: string,
    options: ChatOptions = {},
    restarts = 0
  ): Promise<string> {
    if (!this.isRunning()) {
      throw new Error("No model loaded. Call loadModel() first");
    }

    this.abortController = new AbortController();
    const signal = options.signal ?? this.abortController.signal;
    const root = this.parent ?? this;
    this.rescueAction = null;
    const rescued = new AbortController();
    this.rescueController = rescued;
    const flight = {
      session: this as LlamaServerProvider,
      startedAt: Date.now(),
      lastProgressAt: Date.now(),
      phase: "reading" as RequestStatus["phase"],
    };
    root.inFlight = flight;
    this.lastSummary = null;
    this.lastCapsule = null;
    const userMessage: ChatMessage = { role: "user", content: message };
    const startedAt = performance.now();
    const stalled = new AbortController();
    // Thought going round in circles: dropped, and the message sent again
    // without thinking (repetition.ts)
    const looping = new AbortController();
    // Once per message (ChatOptions.afterLoop); a hosted model's long
    // thinking is held to a stricter test (repetition.ts)
    const thoughtWatch = options.afterLoop
      ? null
      : this.endpoint
        ? new RepetitionWatch(HOSTED_REPEAT_WINDOW, HOSTED_REPEAT_TIMES)
        : new RepetitionWatch();
    let stallTimer: ReturnType<typeof setTimeout> | undefined;
    const stallMs = this.endpoint ? HOSTED_STALL_MS : STALL_MS;
    const watchForStall = () => {
      flight.lastProgressAt = Date.now();
      clearTimeout(stallTimer);
      stallTimer = setTimeout(() => stalled.abort(), stallMs);
    };
    /**
     * The most prompt read and tokens written so far, kept apart: one mark
     * for both was set to the prompt's size by the read, and a thinking
     * reply's count stayed under it, so a server writing 22 tok/s was
     * called stalled 5 minutes after the read (2026-10-26)
     */
    let furthestRead = 0;
    let furthestWritten = 0;
    let firstTokenAt: number | null = null;
    let reply = "";
    /** The reply's thinking, kept only for SHIELD_THOUGHT_LOG */
    let thinking = "";
    let final: ChatStreamChunk | null = null;
    /** The whole prompt, once the server says how long it is */
    let promptTokens = 0;
    let retryWithoutThinking = false;
    let restartAfterStall = false;
    /** The prompt's size as the server counted it, when it refused it as too long */
    let refitFrom: number | null = null;
    let refusedReasoning = false;
    /** How the reply ended, as the server said ("length": at max_tokens) */
    let finishReason = "";
    /** The provider failed before anything was shown: tried again below */
    let providerFailure: { kind: RetryKind; error: unknown } | null = null;
    let rescue: RescueAction | null = null;
    /** What was sent, kept for the server log when it stalls */
    let requestBody: Record<string, unknown> = {};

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

    try {
      // Inside the try: Stop while summarising ends the turn like Stop
      // while replying
      await this.makeRoom(
        message,
        AbortSignal.any([signal, rescued.signal]),
        (progress) => {
          if (progress.phase === "summarising") flight.phase = "summarising";
          options.onProgress?.(progress);
        }
      );
      flight.phase = "reading";

      watchForStall();
      // "none" in the catalog: never thinks. The user's level comes first,
      // except that SHIELD may still ask for no thinking (a retry, a note)
      const level = this.root().thinkingLevel;
      // A hosted model that thought to the reply limit on Default thinks
      // low from then on (overthinks); a level the user chose is kept
      const tamed =
        options.effort ??
        (level === "default" && this.endpoint && overthinks(this.endpoint)
          ? ("low" as const)
          : undefined);
      const thinks =
        (tamed !== undefined && options.thinking !== false) ||
        (options.thinking !== false &&
          level !== "instant" &&
          (level !== "default" || this.reasoningEffort !== "none"));
      const effort =
        tamed ?? effortFor(level, !!this.endpoint) ?? this.reasoningEffort;
      appendServerLog(
        `[SHIELD] chat request, thinking ${thinks ? "on" : "off"}` +
          (this.nativeTools.length > 0
            ? `, ${this.nativeTools.length} native tools`
            : "")
      );
      requestBody = this.shape({
        messages: this.messages(userMessage),
        stream: true,
        stream_options: { include_usage: true },
        // Live progress: reading once per batch, then a count per token
        // that includes thinking, which is not streamed as content
        return_progress: true,
        timings_per_token: true,
        cache_prompt: true,
        temperature: options.temperature ?? 0.7,
        // A ceiling, so a short reply costs no more. Hosted models need it
        // too: deepseek-v4.1-flash's thinking and a test file's write_file
        // went past the 2,048 setting and the call was cut off (2026-11-15)
        max_tokens: this.endpoint
          ? (testReplyLimit() ??
            Math.min(
              Math.max(
                replyTokenLimit(options.maxTokens),
                HOSTED_MIN_REPLY_TOKENS
              ),
              this.endpoint.maxOutputTokens ?? Infinity
            ))
          : replyTokenLimit(options.maxTokens),
        top_p: options.topP ?? 0.9,
        top_k: options.topK ?? 40,
        repeat_penalty: options.repeatPenalty ?? 1.1,
        ...(this.presencePenalty !== undefined
          ? { presence_penalty: this.presencePenalty }
          : {}),
        ...(this.nativeTools.length > 0 ? { tools: this.nativeTools } : {}),
        ...(!thinks
          ? { chat_template_kwargs: { enable_thinking: false } }
          : effort && effort !== "none"
            ? { reasoning_effort: effort }
            : {}),
      });
      if (this.endpoint) {
        appendServerLog(
          `[SHIELD] hosted request: max_tokens ${String(requestBody.max_tokens)}, reasoning ${JSON.stringify(requestBody.reasoning ?? null)}, tool_choice ${JSON.stringify(requestBody.tool_choice ?? null)}`
        );
      }
      // A hosted model reports no reading progress: say what it is doing
      if (this.endpoint) {
        options.onProgress?.({
          phase: "waiting",
          provider: this.endpoint.providerName,
          afterTools: /<tool_result\b|^You executed \d+ tool call/.test(
            message
          ),
          since: Date.now(),
        });
      }
      const response = await fetch(this.chatUrl(), {
        method: "POST",
        headers: this.chatHeaders(),
        signal: AbortSignal.any([
          signal,
          stalled.signal,
          looping.signal,
          rescued.signal,
        ]),
        body: JSON.stringify(requestBody),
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
          requestBody.reasoning !== undefined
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
        refitFrom = measured;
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

      const parser = new SseParser();
      const decoder = new TextDecoder();
      const reader = response.body.getReader();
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
          if (thought) thinking += thought;
          if (thought && this.endpoint) {
            const now = Date.now();
            if (now - lastThoughtReport > 250) {
              lastThoughtReport = now;
              options.onProgress?.({
                phase: "thinking",
                // ~4 characters a token: the provider counts only at the end
                thought: Math.round(thinking.length / 4),
                since: thinkingSince || (thinkingSince = now),
              });
            }
          }
          if (thought && thoughtWatch?.push(thought)) looping.abort();
          const deltas = (
            chunk.choices?.[0]?.delta as { tool_calls?: ToolCallDelta[] }
          )?.tool_calls;
          const text =
            (chunk.choices?.[0]?.delta?.content ?? "") +
            (deltas ? calls.push(deltas) : "");
          if (text) {
            firstTokenAt ??= performance.now();
            reply += text;
            options.onToken?.(text);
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
              const at = reply.search(RESULT_FRAMING);
              if (at >= 0) reply = reply.slice(0, at).trimEnd();
            }
            await reader.cancel().catch(() => undefined);
            break reading;
          }
          const progress = chunkProgress(chunk, promptTokens);
          const advanced =
            progress?.phase === "reading"
              ? progress.done > furthestRead
              : progress?.phase === "writing" &&
                progress.generated > furthestWritten;
          if (text || thought || progress?.phase === "writing") {
            flight.phase = "writing";
          }
          if (progress?.phase === "reading") {
            furthestRead = Math.max(furthestRead, progress.done);
          } else if (progress?.phase === "writing") {
            furthestWritten = Math.max(furthestWritten, progress.generated);
          }
          if (text || thought || advanced) watchForStall();
          if (progress?.phase === "reading") promptTokens = progress.total;
          if (progress) options.onProgress?.(progress);
          if (chunk.timings || chunk.usage)
            final = { ...(final ?? {}), ...chunk };
          if (deltas) structuredDeltas++;
          const ended = (
            chunk.choices?.[0] as { finish_reason?: string | null } | undefined
          )?.finish_reason;
          if (ended) finishReason = ended;
        }
      }
      if (this.endpoint) {
        // What the provider sent back: structured calls, or calls written
        // into the text (a gateway that does not parse the model's markup)
        appendServerLog(
          `[SHIELD] hosted reply: ${structuredDeltas} tool-call chunks, ` +
            `DSML in text: ${reply.includes("DSML") ? "yes" : "no"}, ` +
            `finish: ${finishReason || "none"}, thinking streamed: ${thinking.length} chars, ` +
            `usage ${JSON.stringify(final?.usage ?? null)}`
        );
        // Asked not to think, and thought anyway: "no thinking" is the
        // least effort for this model from now on (remoteEndpoint.ts)
        if (
          !thinks &&
          thinking.length > THOUGHT_DESPITE_OFF_CHARS &&
          !thinksAnyway(this.endpoint)
        ) {
          markThinksAnyway(this.endpoint);
          appendServerLog(
            `[SHIELD] ${this.endpoint.model} thought ${thinking.length} chars when asked not to: "no thinking" is sent as effort low from now on`
          );
        }
      }
      const closing = calls.finish();
      if (closing) {
        reply += closing;
        options.onToken?.(closing);
      }
    } catch (error) {
      const failure =
        this.endpoint && !signal.aborted && reply === ""
          ? retryKind(error)
          : null;
      if (error === REFIT || error === REASONING_REFUSED) {
        // Nothing was written; room is made, or it goes again, below
        if (error === REASONING_REFUSED) refusedReasoning = true;
      } else if (failure) {
        providerFailure = { kind: failure, error };
      } else if (rescued.signal.aborted && !signal.aborted) {
        console.log(
          `[LlamaServer] Request cut off by the user: ${this.rescueAction}`
        );
        appendServerLog(
          `[SHIELD] request cut off by the user: ${this.rescueAction}`
        );
        rescue = this.rescueAction;
      } else if (looping.signal.aborted && !signal.aborted) {
        console.log(
          "[LlamaServer] The model's thinking repeated itself; sending the message again without thinking"
        );
        appendServerLog(
          `[SHIELD] thinking repeated itself after ${thinking.length} chars: request aborted, sending it again without thinking. Its end: ${JSON.stringify(thinking.slice(-400))}`
        );
        retryWithoutThinking = true;
      }
      // Stopped by the user: keep what was generated, like LlamaChatSession
      else if (stalled.signal.aborted && !signal.aborted) {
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
          logStallDetails(requestBody);
        }
        // Once: a server that freezes again on the same message is not
        // helped by a third try
        if (restarts > 0) {
          throw new Error(
            this.endpoint
              ? `${this.serverName()} made no progress for ${stallMs / 60000} minutes, also on a second try, and was given up on.`
              : `llama-server made no progress for ${STALL_MS / 60000} minutes, also after a restart, and was given up on. Stop and reload the model.`
          );
        }
        restartAfterStall = true;
      } else if (!signal.aborted) throw error;
    } finally {
      clearTimeout(stallTimer);
      this.abortController = null;
      this.rescueController = null;
      if (root.inFlight === flight) root.inFlight = null;
      if (process.env.SHIELD_THOUGHT_LOG && !this.endpoint) {
        appendThoughtLog({
          session: this.systemPrompt.slice(0, 60),
          message: message.slice(0, 2000),
          promptTokens,
          thinking,
          reply,
          seconds: +((performance.now() - startedAt) / 1000).toFixed(1),
        });
      }
    }
    // Nothing of a dropped reply is kept: the history is as it was
    if (refusedReasoning) return this.chat(message, options, restarts);
    if (providerFailure) {
      return this.retryAfterProviderFailure(
        message,
        options,
        restarts,
        providerFailure
      );
    }
    if (refitFrom !== null) {
      // Room made from the server's own count, once: a prompt refused
      // again is more than clearing and a summary can bring down. The
      // latest exchange's payloads go too, which making room never clears:
      // a 5,360-character read and a 5,763-character write_file held the
      // window over after the summary, and the same prompt was sent again
      // (Qwen3.8 27B at 8K, 2026-11-05). A file can be read again.
      appendServerLog(
        `[SHIELD] prompt of ${refitFrom} tokens refused as over the window: made room and sent once more`
      );
      this.lastContextTokens = refitFrom - message.length / 3;
      this.clearPayloads(0);
      this.refitting = true;
      try {
        return await this.chat(message, options, restarts);
      } finally {
        this.refitting = false;
      }
    }
    if (rescue === "nudge") {
      const nudged = message.endsWith(NUDGE_NOTE)
        ? message
        : message + NUDGE_NOTE;
      return this.chat(nudged, { ...options, thinking: false }, restarts);
    }
    if (rescue === "restart" || restartAfterStall) {
      await this.restartServer();
      return this.chat(
        message,
        options,
        restarts + (restartAfterStall ? 1 : 0)
      );
    }
    // "skip" goes on like Stop: what was written is kept
    if (retryWithoutThinking) {
      return this.chat(
        message,
        { ...options, thinking: false, afterLoop: true },
        restarts
      );
    }
    // A hosted reply that reached max_tokens inside a tool call: the call's
    // arguments end mid-value and would fail as malformed, and the model
    // tends to send the same large call again. Dropped, and sent once more
    // asking for smaller pieces, as opencode does on an output limit
    // (research, 2026-11-23)
    // A provider that drops a cut call leaves an empty reply: told from a
    // thought-out one by where the tokens went (replyLimits.ts callDropped)
    const atLimit =
      this.endpoint !== null && !signal.aborted && finishReason === "length";
    const cutAt = !atLimit
      ? null
      : reply.trim() !== ""
        ? cutCallStart(reply)
        : callDropped(
              final?.usage as Usage | undefined,
              thinking.length,
              typeof requestBody.max_tokens === "number"
                ? requestBody.max_tokens
                : undefined
            )
          ? 0
          : null;
    if (this.endpoint && cutAt !== null) {
      if (!message.includes(CUT_CALL_NOTE)) {
        appendServerLog(
          `[SHIELD] the reply reached its output limit inside a tool call (${reply.length - cutAt} chars of it): dropped and sent once more asking for smaller pieces`
        );
        this.carryCost(final);
        return this.chat(message + CUT_CALL_NOTE, options, restarts);
      }
      throw new Error(
        `${this.endpoint.model} reached its reply limit in the middle of a tool call, twice. Ask it to write the file in smaller parts.`
      );
    }
    // "length" far short of the limit: the provider ended the reply, not the
    // limit. GLM 5.3 Flash's replies ended at ~50 of 32,768 tokens again and
    // again, with max_tokens 32768 sent (2026-11-24)
    const spentTokens =
      (final?.usage as Usage | undefined)?.completion_tokens ?? 0;
    const endedEarly =
      finishReason === "length" &&
      typeof requestBody.max_tokens === "number" &&
      spentTokens > 0 &&
      spentTokens < requestBody.max_tokens / 2;
    // Each note below is sent at most once per message (includes, not
    // endsWith): the lost-call and empty-reply notes took turns at the end
    // of the message and resent GLM 5.3 Flash's step 183 times (2026-11-24)
    // A call the provider lost on the way: the reply ended normally, with no
    // call, though far more was written than its thinking and text
    // (replyLimits.ts callLost). Asked for again, once per message
    if (
      this.endpoint &&
      !signal.aborted &&
      // "length" at the limit is a cut call (above); far short of it, the
      // provider ended a call it lost: GLM 5.3 Flash, 46 of 32,768 tokens
      (finishReason !== "length" ||
        (typeof requestBody.max_tokens === "number" &&
          ((final?.usage as Usage | undefined)?.completion_tokens ?? 0) <
            requestBody.max_tokens / 2)) &&
      !reply.includes("<tool_call>") &&
      !message.includes(LOST_CALL_NOTE) &&
      callLost(final?.usage as Usage | undefined, thinking.length, reply.length)
    ) {
      appendServerLog(
        `[SHIELD] the reply ended with no call though ${(final?.usage as Usage | undefined)?.completion_tokens} tokens were written (${reply.length} chars of text): the provider lost a call, asked for it again`
      );
      this.carryCost(final);
      return this.chat(message + LOST_CALL_NOTE, options, restarts);
    }
    // A hosted model thought until the reply limit and wrote nothing: GLM
    // 5.3 Flash spent all 32,768 tokens (138K characters, 7 minutes) on
    // the first step of a long task, then did it again with thinking off,
    // and the turn ended with nothing said (2026-11-23). Once more with the
    // least thinking and a note; then said plainly, not left silent.
    if (
      this.endpoint &&
      !signal.aborted &&
      finishReason === "length" &&
      !endedEarly &&
      reply.trim() === "" &&
      thinking.length > 0
    ) {
      if (this.root().thinkingLevel === "default") {
        markOverthinks(this.endpoint);
      }
      if (!message.includes(THOUGHT_OUT_NOTE)) {
        appendServerLog(
          `[SHIELD] thinking used the whole reply limit (${thinking.length} chars) and nothing was written: sent once more at low effort with a note`
        );
        this.carryCost(final);
        return this.chat(
          message + THOUGHT_OUT_NOTE,
          { ...options, thinking: true, effort: "low" },
          restarts
        );
      }
      throw new Error(
        `${this.endpoint.model} spent its whole reply on thinking, twice, and wrote nothing. Set Thinking to Low or Instant for it, then ask again.`
      );
    }
    // Once: nothing at all came back (a hosted model too)
    if (
      reply.trim() === "" &&
      !signal.aborted &&
      !message.includes(EMPTY_REPLY_NOTE)
    ) {
      appendServerLog("[SHIELD] empty reply: sent once more with a note");
      return this.chat(
        message + EMPTY_REPLY_NOTE,
        { ...options, thinking: false },
        restarts
      );
    }
    // Empty again: the turn ended with nothing said, and looked finished
    if (this.endpoint && reply.trim() === "" && !signal.aborted) {
      throw new Error(
        endedEarly
          ? `${this.serverName()} keeps ending ${this.endpoint.model}'s replies early (at ${spentTokens} of ${String(requestBody.max_tokens)} tokens), before its tool call comes through. This is on the provider's side: ask again later, or use another model for this task.`
          : `${this.endpoint.model} sent back an empty reply twice. Ask again, or try another model.`
      );
    }

    // A call the server ran on past its value goes into the history as the
    // calls recovered from it: the model copied the broken one next round
    const content =
      this.nativeTools.length > 0 && !this.endpoint
        ? unswallowQwenCalls(reply)
        : reply;
    // Once, on SHIELD's own server: a reply with a call is the last one
    // again, word for word (a plain answer may well be: "Done."). Qwen3.8 IQ1_M at temperature 0.5 sent the same 435
    // characters and call four times, each after being told the call had
    // been made, until the loop guard stopped it (2026-11-05)
    const previous = [...this.history]
      .reverse()
      .find((m) => m.role === "assistant");
    if (
      !this.varying &&
      !signal.aborted &&
      content.includes("<tool_call>") &&
      content === previous?.content
    ) {
      appendServerLog(
        "[SHIELD] the same reply as last time: sent once more, sampled more loosely"
      );
      this.varying = true;
      try {
        return await this.chat(
          message,
          {
            ...options,
            temperature: Math.min(1, (options.temperature ?? 0.7) + 0.4),
          },
          restarts
        );
      } finally {
        this.varying = false;
      }
    }
    // A removal note the model copied stays out of its history: from its
    // own turns it learns to write more (historyCompaction, 2026-11-09)
    const kept = keptThinking(thinking);
    this.history.push(userMessage, {
      role: "assistant",
      content: stripRemovalNotes(content),
      ...(kept ? { reasoning: kept } : {}),
    });
    if (final?.usage) {
      this.lastContextTokens = nextPromptTokens(final.usage, reply + kept);
    }

    const endedAt = performance.now();
    const outputTokens =
      final?.timings?.predicted_n ?? final?.usage?.completion_tokens ?? 0;
    const hostedBy = this.endpoint ? this.lastServedBy : null;
    let spent = this.endpoint
      ? requestCost(final?.usage as Usage | undefined, this.endpoint.pricing)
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
        final?.timings?.predicted_per_second ??
        // A hosted model's count includes thinking the stream never shows,
        // so timing from the first visible word would overstate its speed:
        // over the whole reply it is the speed the user actually got
        outputTokens /
          Math.max(
            (endedAt -
              (this.endpoint ? startedAt : (firstTokenAt ?? startedAt))) /
              1000,
            1e-3
          ),
      durationMs: endedAt - startedAt,
      ...(hostedBy
        ? { servedBy: { provider: hostedBy.provider, zdr: hostedBy.zdr } }
        : {}),
      ...(cost ?? {}),
    };
    const readingSeconds = ((firstTokenAt ?? endedAt) - startedAt) / 1000;
    console.log(
      `[LlamaServer] Inference complete: ${outputTokens} tokens, ` +
        `${this.lastStats.tokensPerSecond.toFixed(1)} tok/s, ` +
        `first token after ${readingSeconds.toFixed(1)}s, ` +
        `input ${final?.timings?.prompt_n ?? "?"} new tokens`
    );
    return reply;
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
  private memoryAllowed(): boolean {
    const endpoint = this.endpoint;
    if (!endpoint) return true;
    return memorySharing?.(endpoint.providerId, endpoint.model) ?? false;
  }

  private async makeRoom(
    nextMessage: string,
    signal: AbortSignal,
    onProgress?: (progress: ChatProgress) => void
  ): Promise<void> {
    // As the last request sent it: the note goes on from there (noteBody)
    const sent = this.history;
    const sentFloor = this.thoughtFloor;
    if (this.makeRoomCheaply(nextMessage.length)) return;

    onProgress?.({ phase: "summarising" });
    // A hosted model gets the memory check only when memory may go to it
    // (zero retention, or the user shared it): the notes leave the PC
    const memory = this.memoryAllowed();
    const checked = !memory
      ? []
      : await (memoryHooks?.notesToCheck() ?? Promise.resolve([])).catch(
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
          sent,
          sentFloor,
          nextMessage,
          signal,
          checked.map((note) => note.text)
        ))
    );
    if (!summarised) return;
    if (written && memory) memoryHooks?.onNote(written, checked);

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
  private makeRoomCheaply(nextMessageChars: number): boolean {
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

  private clearForRoom(nextMessageChars: number): boolean {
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
        !clearingWorthIt(before.tokens, nextMessageChars, size, mustAt, freed)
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
  private tidySize(): number {
    return this.endpoint
      ? Math.min(this.contextSize, HOSTED_TIDY_TOKENS)
      : this.contextSize;
  }

  /**
   * Go back to the capsule a restored chat saved: the turns it replaced
   * leave the history again, with no new note to write. False when there
   * is none.
   */
  private useSavedCapsule(): boolean {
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

  /** Characters in the history, to measure what a clearing freed */
  private historyChars(): number {
    return withRequestThinking(this.history, this.thoughtFloor).reduce(
      (sum, entry) =>
        sum + entry.content.length + (entry.reasoning?.length ?? 0),
      0
    );
  }

  /** Send only the newest thinking that fits THINKING_CHARS from here on */
  private dropOldThoughts(): void {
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
  private clearStaleReads(): void {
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
  private clearPayloads(keepRecent: number): void {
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

  /**
   * The model's note on the turns about to be removed, told what comes
   * after it (`nextMessage`). `turns`: the history as the last request sent
   * it, before clearing, so the server goes on from its saved state
   * (noteBody).
   */
  private async writeNote(
    turns: ChatMessage[],
    floor: number,
    nextMessage: string,
    signal: AbortSignal,
    remembered: string[] = []
  ): Promise<string> {
    const result = await this.completion(
      {
        ...noteBody(
          this.systemContent(),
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

  applySystemPrompt(prompt: string, tools: ToolDefinition[] = []): void {
    this.systemPrompt = prompt;
    this.nativeTools = openAiTools(tools);
    this.nativeToolChars =
      this.nativeTools.length > 0 ? JSON.stringify(this.nativeTools).length : 0;
    this.toolServers = new Map(
      tools.map((tool) => [tool.name, tool.serverName ?? "filesystem"])
    );
  }

  private async countTokens(texts: string[]): Promise<Map<string, number>> {
    const unique = [...new Set(texts.filter(Boolean))];
    const counts = await Promise.all(
      unique.map(async (content) => {
        const { tokens } = (await this.post("/tokenize", { content })) as {
          tokens: unknown[];
        };
        return [content, tokens.length] as const;
      })
    );
    return new Map(counts);
  }

  /**
   * What fills the context window. Token counts come
   * from the server: one pass collects the text pieces the breakdown needs,
   * they are tokenized, then a second pass reads the counts.
   */
  async getContextBreakdown(): Promise<ContextBreakdown | null> {
    if (!this.isRunning()) return null;

    const history: HistoryItem[] = [
      { type: "system", text: this.systemPrompt },
      // Sent in the system message, but it stands for earlier messages;
      // counted there it would read as tool instructions
      ...(this.capsule
        ? [{ type: "user", text: this.capsuleText() } as HistoryItem]
        : []),
      ...this.history.map((m): HistoryItem =>
        m.role === "user"
          ? { type: "user", text: m.content }
          : { type: "model", response: [m.content] }
      ),
    ];

    // A hosted model has no tokenizer to ask and no chat template to render:
    // the provider's count of the last request stands for the whole chat, the
    // parts are estimated at about three characters a token
    if (this.endpoint) {
      return breakDownContext(history, (text) => Math.ceil(text.length / 3), {
        rendered: this.lastContextTokens || Math.ceil(this.estimateTokens()),
        size: this.contextSize,
        trainContextSize: this.trainContextSize,
      });
    }

    // Some templates refuse a chat without a user message (Bonsai's, built on
    // Qwen3.5's, raises "No user query found"), which is what a new chat is.
    // The pieces counted below stand in for the rendered total then. Such a
    // chat is not sent at all: each refusal was an HTTP 500 in the server
    // log, three at the start of every team run (2026-11-08)
    let prompt = "";
    const messages = this.messages();
    try {
      if (messages.some((m) => m.role === "user")) {
        ({ prompt } = (await this.post("/apply-template", { messages })) as {
          prompt: string;
        });
      }
    } catch (error) {
      console.warn(
        "[LlamaServer] Chat template could not render the chat; counting its parts:",
        error instanceof Error ? error.message.slice(0, 120) : error
      );
    }

    const pieces: string[] = [prompt];
    const window = {
      rendered: 0,
      size: this.contextSize,
      trainContextSize: this.trainContextSize,
    };
    breakDownContext(history, (text) => (pieces.push(text), 0), window);
    const counts = await this.countTokens(pieces);

    return breakDownContext(history, (text) => counts.get(text) ?? 0, {
      ...window,
      rendered: counts.get(prompt) ?? 0,
    });
  }

  async getContextUsage(): Promise<ContextUsage | null> {
    const breakdown = await this.getContextBreakdown();
    return breakdown ? { used: breakdown.used, size: breakdown.size } : null;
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
