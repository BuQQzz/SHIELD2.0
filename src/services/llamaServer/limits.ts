/** Limits and sizes the llama-server provider works to */

/** Loading a 17 GB model into RAM plus fitting takes ~20 s; allow for slow disks */
export const STARTUP_TIMEOUT_MS = 5 * 60_000;
/** Recent server output, shown when it fails to start */
export const LOG_TAIL_LINES = 40;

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
export const THOUGHT_DESPITE_OFF_CHARS = 1000;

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
export function testReplyLimit(): number | undefined {
  return testNumber("SHIELD_HOSTED_MAX_TOKENS");
}

/**
 * SHIELD_HOSTED_WINDOW=<n>: a hosted model's window for test runs, so a
 * long task summarises several times. Off by default.
 */
export function testWindow(): number | undefined {
  return testNumber("SHIELD_HOSTED_WINDOW");
}

function testNumber(name: string): number | undefined {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : undefined;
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
