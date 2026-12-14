/**
 * A hosted model: the same chat handling as a local one, attached to a
 * provider's endpoint instead of a process (ModelRuntime routes to it).
 */

import type { ContextPlan } from "../contextPlanner.js";
import type { ModelConfig } from "../chatTypes.js";
import { LlamaServerProvider } from "../LlamaServerProvider.js";
import {
  parseRemoteModelId,
  type RemoteEndpoint,
  type RemoteProviderSource,
} from "../remote/remoteEndpoint.js";
import {
  catalogBase,
  fetchCatalogContext,
  listRemoteModels,
  zdrBlock,
} from "../remote/remoteModels.js";

/** A hosted model checked and ready to attach */
export interface PreparedRemote {
  endpoint: RemoteEndpoint;
  config: ModelConfig;
}

export class RemoteEngine {
  readonly provider = new LlamaServerProvider();
  private source: RemoteProviderSource | null = null;
  private model: ModelConfig | null = null;

  /** Where saved providers and their keys are found (the ProviderStore) */
  setSource(source: RemoteProviderSource): void {
    this.source = source;
  }

  get loadedModel(): ModelConfig | null {
    return this.model;
  }

  /** The loaded model comes from this provider */
  isFrom(providerId: string): boolean {
    return parseRemoteModelId(this.model?.id ?? "")?.providerId === providerId;
  }

  async unload(): Promise<void> {
    await this.provider.stop();
    this.model = null;
  }

  /** A hosted model's window is the provider's, not a trade against this GPU */
  contextPlan(providerId: string): ContextPlan {
    const context =
      this.source?.resolve(providerId)?.config.defaultContext ?? 32768;
    return {
      trainContextSize: context,
      totalLayers: 0,
      options: [{ contextSize: context, gpuLayers: 0 }],
      recommended: context,
    };
  }

  /**
   * Check a hosted model before anything is unloaded. The provider is asked
   * for its model list first: that proves the key works, gives the model's
   * context window, and shows before anything is sent whether a required
   * zero-retention route exists.
   */
  async prepare(config: ModelConfig): Promise<PreparedRemote> {
    const parsed = parseRemoteModelId(config.id);
    const resolved = parsed && this.source?.resolve(parsed.providerId);
    if (!parsed || !resolved) {
      throw new Error(
        "That provider is not set up, or its key could not be read. Add it again in Settings > Providers."
      );
    }
    const { config: provider, apiKey } = resolved;

    // Asked together: the list proves the key, the catalog gives the window
    const base = catalogBase(provider);
    const [listed, catalog] = await Promise.all([
      listRemoteModels({
        name: provider.name,
        baseUrl: provider.baseUrl,
        apiKey,
      }),
      base ? fetchCatalogContext(base, parsed.model) : undefined,
    ]);
    if (!listed.ok) throw new Error(listed.error);
    const model = listed.models?.find((m) => m.id === parsed.model);
    // A model the user allowed without a zero-retention route is not held to
    // it, and its request does not ask for one (so the provider is free to
    // serve it, and the reply's badge reports what it really was)
    const allowedNoZdr = (provider.allowNoZdr ?? []).includes(parsed.model);
    const requireZdr = provider.requireZdr && !allowedNoZdr;
    if (requireZdr && model) {
      const blocked = zdrBlock(provider.name, model);
      if (blocked) throw new Error(blocked);
    }

    // The user's own choice, else what the provider says this model takes
    // (every model differs: a flash model at 1M, another at 128K), else the
    // provider's default for a model it does not describe
    const contextSize =
      config.contextSize ??
      catalog?.usable ??
      model?.contextLength ??
      provider.defaultContext;
    console.log(
      `[Remote] Context ${contextSize} for ${parsed.model} (${
        config.contextSize
          ? "chosen"
          : catalog
            ? `provider catalog: window ${catalog.contextWindow ?? "?"}, input ${catalog.maxInputTokens ?? "?"}`
            : model?.contextLength
              ? "provider's model list"
              : "default, the provider did not say"
      })`
    );
    // Native tool calls unless the provider's catalog lists what the model
    // takes without tools; then the model writes its calls as text
    const tools = catalog?.tools;
    console.log(
      `[Remote] Tool calls for ${parsed.model}: ${tools === false ? "as text (the catalog lists no tools)" : tools ? "native (the catalog lists tools)" : "native (the catalog does not say)"}`
    );
    return {
      endpoint: {
        providerId: provider.id,
        providerName: provider.name,
        baseUrl: provider.baseUrl,
        apiKey,
        model: parsed.model,
        contextSize,
        requireZdr,
        ...(catalog?.pricing ? { pricing: catalog.pricing } : {}),
        ...(catalog?.maxOutputTokens
          ? { maxOutputTokens: catalog.maxOutputTokens }
          : {}),
        tools,
      },
      config: { ...config, contextSize, nativeToolCalls: tools },
    };
  }

  async attach(prepared: PreparedRemote, systemPrompt: string): Promise<void> {
    await this.provider.attach(prepared.endpoint, systemPrompt);
    this.model = prepared.config;
  }
}
