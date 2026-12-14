/**
 * Model runtime facade (main process only)
 *
 * The IPC layer talks to this; it routes each model to what runs it:
 * - a library model: a SHIELD-managed llama-server (engines/LocalEngine)
 * - a hosted model: the same chat handling, attached to a provider
 *   (engines/RemoteEngine)
 *
 * Only one model is loaded at a time. Switching stops the other first, so
 * a new local model gets the whole GPU.
 */

import type { ThinkingLevel } from "../config/thinking.js";
import type { RecommendedSampling } from "./modelSampling.js";
import type { ContextPlan } from "./contextPlanner.js";
import type { MemoryCheck, MemoryNeed } from "./memoryCheck.js";
import type { ContextBreakdown } from "./contextBreakdown.js";
import type {
  ChatOptions,
  ContextUsage,
  GenerationStats,
  ModelConfig,
} from "./chatTypes.js";
import {
  getHardwareInfo,
  getLlamaBindings,
  setModelsDir,
} from "./localModels.js";
import type { LlamaServerProvider } from "./LlamaServerProvider.js";
import type { RequestStatus, RescueAction } from "./llamaServer/rescue.js";
import type { SavedCapsule, SavedMessage } from "./taskCapsule.js";
import type { ToolDefinition } from "../types/prompts.js";
import {
  isRemoteModelId,
  parseRemoteModelId,
  type GatewayPosture,
  type RemoteProviderSource,
} from "./remote/remoteEndpoint.js";
import { LocalEngine } from "./engines/LocalEngine.js";
import { RemoteEngine } from "./engines/RemoteEngine.js";
import { AgentSessions } from "./engines/AgentSessions.js";

type Engine = "server" | "remote";

export class ModelRuntime {
  private readonly local = new LocalEngine();
  private readonly remote = new RemoteEngine();
  private readonly agents = new AgentSessions();
  private engine: Engine | null = null;
  private systemPrompt = "You are a helpful AI assistant.";
  /** Estimated memory of the loaded model; freed before the next load */
  private held: MemoryNeed | undefined;

  /**
   * Where the server PID is kept; a server orphaned by a crash is stopped
   * here on the next launch.
   */
  setStateDir(dir: string): void {
    this.local.setStateDir(dir);
  }

  setCustomModelsDir(dir: string | undefined): void {
    setModelsDir(dir);
  }

  /** Where saved providers and their keys are found (the ProviderStore) */
  setProviderSource(source: RemoteProviderSource): void {
    this.remote.setSource(source);
  }

  /**
   * The provider that serves the loaded model: the local server or the
   * hosted model. Null when no model is loaded.
   */
  private get hosted(): LlamaServerProvider | null {
    if (this.engine === "server") return this.local.server;
    if (this.engine === "remote") return this.remote.provider;
    return null;
  }

  /** Stop using a provider that was removed, if its model is the loaded one */
  async forgetProvider(providerId: string): Promise<void> {
    if (this.engine !== "remote" || !this.remote.isFrom(providerId)) return;
    this.agents.closeAll();
    await this.remote.unload();
    this.engine = null;
  }

  /** Loads the llama.cpp bindings used for VRAM and GGUF reading */
  async initialize(): Promise<void> {
    await getLlamaBindings();
  }

  getHardwareInfo() {
    return getHardwareInfo();
  }

  /**
   * Loads the model, unless it needs more system memory than is free and
   * the user has not accepted that (`allowLowMemory`): then nothing is
   * unloaded or loaded, and `memory` says why.
   */
  async loadModel(
    config: ModelConfig
  ): Promise<{ warning?: string; memory?: MemoryCheck }> {
    // A hosted model needs none of this machine's memory, and frees what the
    // model it replaces held
    if (isRemoteModelId(config.id)) {
      this.held = undefined;
      return this.loadEngine(config);
    }

    const { need, blocked } = await this.local.checkMemory(config, this.held);
    if (blocked) return { memory: blocked };

    this.held = undefined;
    const result = await this.loadEngine(config);
    this.held = need;
    return result;
  }

  private async loadEngine(config: ModelConfig): Promise<{ warning?: string }> {
    this.agents.closeAll();
    if (isRemoteModelId(config.id)) {
      const prepared = await this.remote.prepare(config);
      // Nothing runs here: free the GPU and RAM a local model held
      await this.local.release();
      await this.remote.attach(prepared, this.systemPrompt);
      this.engine = "remote";
      return {};
    }

    if (this.remote.provider.isRunning()) await this.remote.provider.stop();
    await this.local.load(config, this.systemPrompt, this.engine === "server");
    this.engine = "server";
    return {};
  }

  async getContextPlan(modelId: string): Promise<ContextPlan> {
    const remote = parseRemoteModelId(modelId);
    if (remote) return this.remote.contextPlan(remote.providerId);
    return this.local.contextPlan(modelId);
  }

  /**
   * The sampling a library model recommends: its GGUF's general.sampling,
   * else the catalog's, else null. None for a hosted model.
   */
  getRecommendedSampling(modelId: string): Promise<RecommendedSampling | null> {
    if (isRemoteModelId(modelId)) return Promise.resolve(null);
    return this.local.recommendedSampling(modelId);
  }

  /** The loaded model's provider; throws when none is loaded */
  private get loaded(): LlamaServerProvider {
    if (!this.hosted) throw new Error("No model loaded. Load one first.");
    return this.hosted;
  }

  chat(message: string, options: ChatOptions = {}): Promise<string> {
    return this.loaded.chat(message, options);
  }

  chatStreaming(
    message: string,
    onToken: (token: string) => void,
    options: Omit<ChatOptions, "onToken"> = {}
  ): Promise<string> {
    return this.chat(message, { ...options, onToken });
  }

  getLastStats(): GenerationStats | null {
    return this.hosted?.getLastStats() ?? null;
  }

  /** The capsule the last request wrote to make room (llama-server only) */
  getLastSummary(): string | null {
    return this.hosted?.getLastSummary() ?? null;
  }

  /** The same capsule for the chat to save and restore from */
  getLastCapsule(): SavedCapsule | null {
    return this.hosted?.getLastCapsule() ?? null;
  }

  /** The loaded model runs at a provider: what is said to it leaves this device */
  isHosted(): boolean {
    return this.engine === "remote";
  }

  /**
   * How a hosted provider said the last request was served: which provider
   * answered, and whether it reported zero data retention. Null for a local
   * model, which sends nothing anywhere.
   */
  getLastServedBy(): GatewayPosture | null {
    return this.engine === "remote"
      ? this.remote.provider.getLastServedBy()
      : null;
  }

  async getContextUsage(): Promise<ContextUsage | null> {
    return this.hosted?.getContextUsage() ?? null;
  }

  async getContextBreakdown(): Promise<ContextBreakdown | null> {
    return this.hosted?.getContextBreakdown() ?? null;
  }

  getModelInfo(): ModelConfig | null {
    if (this.engine === "remote") return this.remote.loadedModel;
    return this.engine === "server" ? this.local.loadedModel : null;
  }

  isModelLoaded(): boolean {
    return this.hosted?.isRunning() ?? false;
  }

  setChatHistory(messages: SavedMessage[]): void {
    this.hosted?.setChatHistory(messages);
  }

  clearHistory(): void {
    this.hosted?.clearHistory();
  }

  stopGeneration(): void {
    this.hosted?.stopGeneration();
    this.agents.stopAll();
  }

  /** The request in progress, for the stuck bar */
  requestStatus(): RequestStatus | null {
    return this.hosted?.requestStatus() ?? null;
  }

  /** Nudge, skip or restart a request that looks stuck (rescue.ts) */
  rescue(action: RescueAction): boolean {
    return this.hosted?.rescue(action) ?? false;
  }

  /**
   * A chat for a sub-agent: own system prompt and history, on the model that
   * is loaded.
   */
  createAgentSession(
    systemPrompt: string,
    tools: ToolDefinition[] = []
  ): string {
    return this.agents.open(this.hosted, systemPrompt, tools);
  }

  agentChat(
    id: string,
    message: string,
    options: ChatOptions = {}
  ): Promise<string> {
    return this.agents.chat(id, message, options);
  }

  /** Tokens the session's last request used, against the window */
  getAgentContext(id: string): { used: number; size: number } {
    return this.agents.context(id);
  }

  closeAgentSession(id: string): void {
    this.agents.close(id);
  }

  /** The user's thinking level for the loaded model; both providers keep it */
  setThinkingLevel(level: ThinkingLevel): void {
    this.local.server.setThinkingLevel(level);
    this.remote.provider.setThinkingLevel(level);
  }

  /** Both providers keep it, so a model switch starts with the right prompt */
  async applySystemPrompt(
    prompt: string,
    tools?: ToolDefinition[]
  ): Promise<void> {
    this.systemPrompt = prompt;
    this.local.server.applySystemPrompt(prompt, tools);
    this.remote.provider.applySystemPrompt(prompt, tools);
  }

  getSystemPrompt(): string {
    return this.systemPrompt;
  }

  generateTitle(userMessage: string): Promise<string> {
    return this.loaded.generateTitle(userMessage);
  }

  async dispose(): Promise<void> {
    this.agents.closeAll();
    await this.local.server.stop();
    await this.remote.provider.stop();
  }
}

let instance: ModelRuntime | null = null;

export function getModelRuntime(): ModelRuntime {
  instance ??= new ModelRuntime();
  return instance;
}
