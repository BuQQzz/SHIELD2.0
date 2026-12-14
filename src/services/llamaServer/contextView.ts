/** What fills the context window, for the chat's meter: a layer of LlamaServerProvider */

import {
  breakDownContext,
  type ContextBreakdown,
  type HistoryItem,
} from "../contextBreakdown.js";
import type { ContextUsage } from "../chatTypes.js";
import { RoomMaking } from "./roomMaking.js";

export abstract class ContextView extends RoomMaking {
  protected async countTokens(texts: string[]): Promise<Map<string, number>> {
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
}
