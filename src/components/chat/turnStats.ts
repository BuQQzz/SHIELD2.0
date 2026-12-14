/** Totals for a reply and for a conversation: tokens, speed, cost */

import type { Message } from "@/types/conversation";

export interface TurnStats {
  outputTokens: number;
  tokensPerSecond: number;
  durationMs: number;
  /**
   * For a hosted model: who answered and whether it reported zero retention,
   * over every generation in the reply. Zero retention only if each one was.
   */
  servedBy?: { provider?: string; zdr?: boolean };
  /** What the reply's hosted requests cost, in US dollars, when known */
  cost?: number;
  /** The same at the provider's listed prices */
  listedCost?: number;
}

/** One line for the whole reply: every generation in it, summed */
export function turnStats(messages: Message[]): TurnStats | null {
  let outputTokens = 0;
  let durationMs = 0;
  let servedBy: TurnStats["servedBy"];
  let cost: number | undefined;
  let listedCost: number | undefined;
  for (const m of messages) {
    if (typeof m.stats?.cost === "number") cost = (cost ?? 0) + m.stats.cost;
    if (typeof m.stats?.listedCost === "number")
      listedCost = (listedCost ?? 0) + m.stats.listedCost;
    if (!m.stats || m.stats.outputTokens <= 0) continue;
    outputTokens += m.stats.outputTokens;
    durationMs += m.stats.durationMs;
    const served = m.stats.servedBy;
    if (served) {
      servedBy = servedBy
        ? {
            provider:
              servedBy.provider === served.provider
                ? served.provider
                : "several providers",
            zdr:
              servedBy.zdr === true && served.zdr === true
                ? true
                : servedBy.zdr === false || served.zdr === false
                  ? false
                  : undefined,
          }
        : { ...served };
    }
  }
  if (outputTokens === 0 || durationMs <= 0) return null;
  return {
    outputTokens,
    durationMs,
    tokensPerSecond: outputTokens / (durationMs / 1000),
    ...(servedBy ? { servedBy } : {}),
    ...(cost !== undefined ? { cost } : {}),
    ...(listedCost !== undefined ? { listedCost } : {}),
  };
}

/** What a conversation's hosted requests cost, in US dollars; undefined if none is known */
export function conversationCost(
  messages: Message[]
): { cost: number; listedCost?: number } | undefined {
  let cost: number | undefined;
  let listedCost: number | undefined;
  for (const m of messages) {
    if (typeof m.stats?.cost === "number") cost = (cost ?? 0) + m.stats.cost;
    if (typeof m.stats?.listedCost === "number")
      listedCost = (listedCost ?? 0) + m.stats.listedCost;
  }
  if (cost === undefined) return undefined;
  return { cost, ...(listedCost !== undefined ? { listedCost } : {}) };
}
