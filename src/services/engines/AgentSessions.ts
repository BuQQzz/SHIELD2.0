/**
 * Chats of sub-agents (agent teams): each has its own system prompt and
 * history, on the model that is loaded.
 */

import type { ChatOptions } from "../chatTypes.js";
import type { LlamaServerProvider } from "../LlamaServerProvider.js";
import type { ToolDefinition } from "../../types/prompts.js";

export class AgentSessions {
  private sessions = new Map<string, LlamaServerProvider>();
  private nextId = 1;

  open(
    host: LlamaServerProvider | null,
    systemPrompt: string,
    tools: ToolDefinition[] = []
  ): string {
    if (!host || !host.isRunning()) {
      throw new Error("Agent teams need a loaded model. Load one first.");
    }
    const id = `agent-${this.nextId++}`;
    this.sessions.set(
      id,
      host.fork(systemPrompt, { keepWholeHistory: true, tools })
    );
    return id;
  }

  private get(id: string): LlamaServerProvider {
    const session = this.sessions.get(id);
    if (!session) throw new Error(`Unknown agent session ${id}`);
    return session;
  }

  chat(
    id: string,
    message: string,
    options: ChatOptions = {}
  ): Promise<string> {
    return this.get(id).chat(message, options);
  }

  /** Tokens the session's last request used, against the window */
  context(id: string): { used: number; size: number } {
    return this.get(id).getMeasuredContext();
  }

  close(id: string): void {
    this.sessions.get(id)?.stopGeneration();
    this.sessions.delete(id);
  }

  closeAll(): void {
    for (const id of [...this.sessions.keys()]) {
      this.close(id);
    }
  }

  stopAll(): void {
    for (const session of this.sessions.values()) {
      session.stopGeneration();
    }
  }
}
