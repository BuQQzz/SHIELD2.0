/**
 * A library model on this machine: the SHIELD-managed llama-server, its
 * context plans and recommended sampling (ModelRuntime routes to it).
 */

import path from "path";
import { readGgufFileInfo } from "node-llama-cpp";
import { getModelById, usesLlamaServer } from "../../config/models.js";
import { resolveServerProfile } from "../../config/modelProfile.js";
import {
  samplingFromGguf,
  type RecommendedSampling,
} from "../modelSampling.js";
import { planServerContext, type ContextPlan } from "../contextPlanner.js";
import {
  assessMemory,
  readSystemMemory,
  type MemoryCheck,
  type MemoryNeed,
} from "../memoryCheck.js";
import type { ModelConfig } from "../chatTypes.js";
import {
  getHardwareInfo,
  getLlamaBindings,
  nominalGB,
  resolveModelFile,
  resolveModelPath,
} from "../localModels.js";
import { LlamaServerProvider } from "../LlamaServerProvider.js";
import { killOrphanedServer } from "../llamaServer/orphanedServer.js";

export class LocalEngine {
  readonly server = new LlamaServerProvider();
  private model: ModelConfig | null = null;
  private requestedContext: number | undefined;
  private plans = new Map<string, Promise<ContextPlan>>();
  private samplings = new Map<string, Promise<RecommendedSampling | null>>();
  private pidFile: string | undefined;

  constructor() {
    // Never leave a server holding the GPU after SHIELD exits
    process.once("exit", () => this.server.killNow());
  }

  /**
   * Where the server PID is kept; a server orphaned by a crash is stopped
   * here on the next launch.
   */
  setStateDir(dir: string): void {
    this.pidFile = path.join(dir, "llama-server.pid");
    killOrphanedServer(this.pidFile);
  }

  /** The model the server runs, with the context it really got */
  get loadedModel(): ModelConfig | null {
    return this.model;
  }

  /** A hosted model takes over: free the GPU and RAM the server held */
  async release(): Promise<void> {
    if (this.server.isRunning()) await this.server.stop();
    this.model = null;
  }

  /**
   * Start the server for `config`, unless it already runs that model with
   * the same choices (`active`: the server is the engine in use).
   */
  async load(
    config: ModelConfig,
    systemPrompt: string,
    active: boolean
  ): Promise<void> {
    const model = getModelById(config.id);
    if (!model || !usesLlamaServer(model.runtime)) {
      throw new Error(
        `Unknown model "${config.id}". Pick one from the library.`
      );
    }

    if (
      active &&
      this.server.isRunning() &&
      this.model?.id === config.id &&
      this.requestedContext === config.contextSize &&
      this.model.speculative === config.speculative
    ) {
      return;
    }

    const installed = await resolveModelFile(config.id);
    const { vramGB } = await getHardwareInfo();
    const profile = resolveServerProfile(model, installed.file, { vramGB });
    const contextSize =
      config.contextSize ?? (await this.contextPlan(config.id)).recommended;
    await this.server.load({
      modelPath: installed.path,
      contextSize,
      systemPrompt,
      pidFile: this.pidFile,
      placement: profile.placement,
      reasoningEffort: profile.reasoningEffort,
      reasoningBudget: profile.reasoningBudget,
      presencePenalty: profile.presencePenalty,
      speculative:
        config.speculative === "off" ? { type: "none" } : profile.speculative,
      minP: profile.minP,
    });

    this.requestedContext = config.contextSize;
    this.model = { ...config, contextSize: this.server.getContextSize() };
  }

  /**
   * Whether this machine has the free memory for `config`, counting what the
   * loaded model (`held`) frees. `blocked` says why not; `need` is what it
   * will hold once loaded.
   */
  async checkMemory(
    config: ModelConfig,
    held: MemoryNeed | undefined
  ): Promise<{ need?: MemoryNeed; blocked?: MemoryCheck }> {
    // Reading free commit takes ~1.5 s on Windows; overlap it with the plan
    const system = config.allowLowMemory ? undefined : readSystemMemory();
    const need = await this.estimateMemory(config);
    if (need && system) {
      const check = assessMemory(need, await system, held);
      if (!check.ok) {
        console.warn(
          `[ModelRuntime] Holding back ${config.id}: ${check.problems.join(" ")}`
        );
        return { need, blocked: check };
      }
    }
    return { need };
  }

  /**
   * What the model needs at the context it will load with, from the
   * context plan. Undefined when the plan cannot be made - the load then
   * goes ahead unchecked rather than being blocked by the estimate.
   */
  private async estimateMemory(
    config: ModelConfig
  ): Promise<MemoryNeed | undefined> {
    try {
      const plan = await this.contextPlan(config.id);
      const size = config.contextSize ?? plan.recommended;
      const option =
        plan.options.find((o) => o.contextSize >= size) ?? plan.options.at(-1);
      return option?.memory;
    } catch (error) {
      console.warn("[ModelRuntime] No memory estimate:", error);
      return undefined;
    }
  }

  async contextPlan(modelId: string): Promise<ContextPlan> {
    const model = getModelById(modelId);
    if (!model || !usesLlamaServer(model.runtime)) {
      throw new Error(`Unknown model "${modelId}". Pick one from the library.`);
    }

    const installed = await resolveModelFile(modelId);
    const modelPath = installed.path;
    let plan = this.plans.get(modelPath);
    if (!plan) {
      plan = getLlamaBindings().then(async (llama) => {
        const { total } = await llama.getVramState();
        const profile = resolveServerProfile(model, installed.file, {
          vramGB: llama.gpu === false ? null : nominalGB(total),
        });
        const contextPlan = await planServerContext(
          modelPath,
          llama,
          total,
          profile.contextSize,
          profile.placement?.allLayersOnGpu === true
        );
        return { ...contextPlan, speculative: profile.speculative?.type };
      });
      plan.catch(() => this.plans.delete(modelPath));
      this.plans.set(modelPath, plan);
    }
    return plan;
  }

  /**
   * The sampling a library model recommends: its GGUF's general.sampling,
   * else the catalog's (Qwen3-Coder's file has none), else null.
   */
  recommendedSampling(modelId: string): Promise<RecommendedSampling | null> {
    let found = this.samplings.get(modelId);
    if (!found) {
      found = resolveModelPath(modelId)
        .then((modelPath) =>
          readGgufFileInfo(modelPath, { readTensorInfo: false })
        )
        // Read from the file, though node-llama-cpp's types leave it out
        .then((info) =>
          samplingFromGguf(
            (info.metadata.general as { sampling?: unknown } | undefined)
              ?.sampling
          )
        )
        .catch(() => null)
        .then((fromFile): RecommendedSampling | null => {
          const model = getModelById(modelId);
          // The server's --min-p, not a request value
          const { minP: _minP, ...catalog } = model?.sampling ?? {};
          const found: RecommendedSampling | null =
            fromFile ??
            (model?.sampling ? { source: "catalog", ...catalog } : null);
          return found && model?.toolTemperatureCap !== undefined
            ? { ...found, toolTemperatureCap: model.toolTemperatureCap }
            : found;
        });
      this.samplings.set(modelId, found);
    }
    return found;
  }
}
