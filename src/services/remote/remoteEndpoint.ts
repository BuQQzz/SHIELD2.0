/**
 * Talking to a remote OpenAI-compatible provider (main process only)
 *
 * LlamaServerProvider keeps the chat, the summaries and the stall handling,
 * and sends its requests to llama-server in that server's own dialect. For a
 * remote provider it attaches to one of these endpoints instead: the same
 * requests, cut down to the standard fields, with the key, the model, and -
 * when the user requires it - a demand for zero data retention that the
 * response is checked against.
 */

import type { ModelPricing } from "./cost.js";
import type { ProviderConfig } from "../../types/providers.js";

export {
  markOverthinks,
  markThinksAnyway,
  overthinks,
  thinksAnyway,
} from "./endpointQuirks.js";
export {
  adaptRequestBody,
  completionsUrl,
  normaliseBaseUrl,
  requestHeaders,
} from "./endpointRequests.js";
export {
  ZdrNotConfirmedError,
  checkPosture,
  describeHttpError,
  gatewayPosture,
} from "./gatewayPosture.js";
export type { GatewayPosture } from "./gatewayPosture.js";

/** Model ids of remote models: `remote:<provider id>:<the provider's model id>` */
const REMOTE_PREFIX = "remote:";

/** What a chat session needs to reach a remote model */
export interface RemoteEndpoint {
  providerId: string;
  providerName: string;
  /** Without a trailing slash, e.g. https://api.example.com/v1 */
  baseUrl: string;
  apiKey: string;
  /** Sent as `model` */
  model: string;
  /** Context window the chat is managed against */
  contextSize: number;
  /**
   * Zero data retention is required: the request asks for it, and the reply
   * is thrown away unless the provider says it was served that way.
   */
  requireZdr: boolean;
  /** What a request costs, when the provider's catalog says (cost.ts) */
  pricing?: ModelPricing;
  /** The most a reply may be, from the provider's catalog */
  maxOutputTokens?: number;
  /**
   * The provider refused a request for its reasoning setting: later
   * requests leave the setting out and the model thinks as it does
   */
  reasoningRejected?: boolean;
  /**
   * The model thinks when asked not to (effort "none"), and "no thinking"
   * is sent as the least effort instead (thinksAnyway).
   */
  thinksAnyway?: boolean;
  /**
   * Whether the provider says this model takes tool definitions. Unset:
   * it did not say, and the tools are sent (usesNativeToolCalling). False:
   * its provider listed what the model takes without tools, so they are
   * left out and the model writes calls as text (2026-11-16).
   */
  tools?: boolean;
}

/** Finds a saved provider and its key; the ProviderStore in the main process */
export interface RemoteProviderSource {
  resolve(
    providerId: string
  ): { config: ProviderConfig; apiKey: string } | undefined;
}

/**
 * Whether SHIELD's memory may go to this model of a saved provider: the
 * same rule the renderer's sharesMemory applies to the picker's options.
 * Held to zero retention (required and not waived for this model), or the
 * user chose to share with it. Otherwise a provider may keep what it is sent.
 */
export function memorySharedWith(
  config: Pick<ProviderConfig, "requireZdr" | "allowNoZdr" | "shareMemory">,
  model: string
): boolean {
  const zdrHeld =
    config.requireZdr && !(config.allowNoZdr ?? []).includes(model);
  return zdrHeld || (config.shareMemory ?? []).includes(model);
}

export function remoteModelId(providerId: string, model: string): string {
  return `${REMOTE_PREFIX}${providerId}:${model}`;
}

export function isRemoteModelId(id: string | undefined): boolean {
  return !!id && id.startsWith(REMOTE_PREFIX);
}

/** The provider and model a remote model id names, or null */
export function parseRemoteModelId(
  id: string
): { providerId: string; model: string } | null {
  if (!isRemoteModelId(id)) return null;
  const rest = id.slice(REMOTE_PREFIX.length);
  const split = rest.indexOf(":");
  // A model id may hold colons ("name:free"); a provider id never does
  if (split <= 0 || split === rest.length - 1) return null;
  return { providerId: rest.slice(0, split), model: rest.slice(split + 1) };
}
