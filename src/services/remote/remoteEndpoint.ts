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

/**
 * Models seen to think when asked not to, by provider and model, for the
 * life of the app: a reload of the model keeps what was learned. GLM 5.3
 * Flash took effort "none" and thought 2,134 tokens on a small question,
 * 22 on "low"; asked again without thinking after an empty reply, it
 * thought 22K tokens before its first step (2026-11-22). DeepSeek V4.1
 * Flash thinks not at all on "none", and keeps it.
 */
const THINKS_ANYWAY = new Set<string>();

export function thinksAnyway(endpoint: RemoteEndpoint): boolean {
  return (
    !!endpoint.thinksAnyway ||
    THINKS_ANYWAY.has(`${endpoint.providerId}:${endpoint.model}`)
  );
}

export function markThinksAnyway(endpoint: RemoteEndpoint): void {
  endpoint.thinksAnyway = true;
  THINKS_ANYWAY.add(`${endpoint.providerId}:${endpoint.model}`);
}

/**
 * Models seen to think until the reply limit on the Default level, for the
 * life of the app. GLM 5.3 Flash spent all 32,768 tokens thinking on the
 * first step of a long task, twice in a row, and wrote nothing (2026-11-23);
 * on the next run it did not. Default is SHIELD's choice, so for such a
 * model SHIELD asks for low effort from then on. A level the user chose
 * is kept.
 */
const OVERTHINKS = new Set<string>();

export function overthinks(endpoint: RemoteEndpoint): boolean {
  return OVERTHINKS.has(`${endpoint.providerId}:${endpoint.model}`);
}

export function markOverthinks(endpoint: RemoteEndpoint): void {
  OVERTHINKS.add(`${endpoint.providerId}:${endpoint.model}`);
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

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "127.0.0.1" ||
    host === "[::1]" ||
    host === "::1"
  );
}

/**
 * The address a provider is reached at, checked: https (plain http only for
 * a server on this computer, such as a self-hosted gateway), no credentials
 * in the address, no query. Without a trailing slash.
 */
export function normaliseBaseUrl(input: string): string {
  const trimmed = input.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error("That is not a valid address.");
  }
  if (url.username || url.password) {
    throw new Error("Keep keys and passwords out of the address.");
  }
  if (url.search || url.hash) {
    throw new Error("The address should have no query or fragment.");
  }
  const local = isLoopbackHost(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new Error(
      "Use an https address. Plain http is only allowed for a server on this computer."
    );
  }
  return url.toString().replace(/\/+$/, "");
}

/**
 * The fields a standard chat completions API accepts. llama-server's own
 * extras (cache_prompt, top_k, repeat_penalty, return_progress,
 * timings_per_token, chat_template_kwargs) are left out: a hosted gateway
 * may refuse a body with fields it does not know.
 */
const STANDARD_FIELDS = [
  "messages",
  "stream",
  "stream_options",
  "temperature",
  "max_tokens",
  "top_p",
  // Native tool calls (usesNativeToolCalling): the API returns them as
  // structured calls, read back into SHIELD's form as they stream
  "tools",
  "tool_choice",
] as const;

/** A request written for llama-server, as one a hosted provider takes */
export function adaptRequestBody(
  body: Record<string, unknown>,
  endpoint: RemoteEndpoint
): Record<string, unknown> {
  const adapted: Record<string, unknown> = { model: endpoint.model };
  for (const field of STANDARD_FIELDS) {
    if (body[field] !== undefined) adapted[field] = body[field];
  }
  // The model's earlier thinking goes back to llama-server within a request
  // (withRequestThinking, 2026-11), but reasoning_content in a sent message
  // is not standard: DeepSeek's own API refuses it, and a gateway may too.
  // The same for `reasoning`, which nativeHistory puts beside a reply's calls
  if (Array.isArray(adapted.messages)) {
    adapted.messages = (adapted.messages as Record<string, unknown>[]).map(
      (message) => {
        if (!("reasoning_content" in message) && !("reasoning" in message)) {
          return message;
        }
        const {
          reasoning_content: _thinking,
          reasoning: _reasoning,
          ...rest
        } = message;
        return rest;
      }
    );
  }
  // How much to think, in the OpenRouter-compatible form the gateway takes:
  // llama-server's "no thinking" switch, else an effort (config/thinking.ts)
  if (!endpoint.reasoningRejected) {
    const kwargs = body.chat_template_kwargs as
      { enable_thinking?: boolean } | undefined;
    if (kwargs?.enable_thinking === false) {
      adapted.reasoning = { effort: thinksAnyway(endpoint) ? "low" : "none" };
    } else if (typeof body.reasoning_effort === "string") {
      adapted.reasoning = { effort: body.reasoning_effort };
    }
  }
  // A model whose provider said it takes no tool definitions: another
  // field it does not know may get the request refused
  if (endpoint.tools === false) {
    delete adapted.tools;
    delete adapted.tool_choice;
  }
  // The OpenRouter-compatible field the gateway reads: serve this request
  // only through providers that keep no copy of it
  if (endpoint.requireZdr) adapted.provider = { zdr: true };
  return adapted;
}

export function requestHeaders(
  endpoint: RemoteEndpoint
): Record<string, string> {
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${endpoint.apiKey}`,
  };
}

export function completionsUrl(endpoint: RemoteEndpoint): string {
  return `${endpoint.baseUrl}/chat/completions`;
}

/** What a gateway's response headers say about how the request was served */
export interface GatewayPosture {
  /** The provider that answered, e.g. "bedrock" */
  provider?: string;
  /** The gateway's own verdict: that route keeps no copy of the request */
  zdr?: boolean;
  requestId?: string;
}

export function gatewayPosture(headers: {
  get(name: string): string | null;
}): GatewayPosture {
  const zdr = headers.get("x-gateway-zdr")?.trim().toLowerCase();
  return {
    provider: headers.get("x-gateway-provider") ?? undefined,
    zdr: zdr === "true" ? true : zdr === "false" ? false : undefined,
    requestId: headers.get("x-request-id") ?? undefined,
  };
}

/**
 * Thrown when zero data retention is required and the provider did not say
 * the request was served that way. The reply is not read or kept.
 */
export class ZdrNotConfirmedError extends Error {
  constructor(
    readonly providerName: string,
    readonly posture: GatewayPosture
  ) {
    super(
      `${providerName} did not confirm zero data retention for this request` +
        ` (it reported ${posture.zdr === false ? "that the route keeps data" : "nothing"}). ` +
        `The reply was thrown away. Turn off "Require zero data retention" in Settings > Providers to use this model anyway.`
    );
    this.name = "ZdrNotConfirmedError";
  }
}

/** Throws unless a required zero-retention route served the response */
export function checkPosture(
  endpoint: RemoteEndpoint,
  headers: { get(name: string): string | null }
): GatewayPosture {
  const posture = gatewayPosture(headers);
  if (endpoint.requireZdr && posture.zdr !== true) {
    throw new ZdrNotConfirmedError(endpoint.providerName, posture);
  }
  return posture;
}

/**
 * A failed request as a sentence for the user. The provider's own message is
 * kept short; the key is never part of it.
 */
export function describeHttpError(
  providerName: string,
  status: number,
  body: string
): string {
  let detail = "";
  try {
    const parsed = JSON.parse(body) as {
      error?: { message?: string; code?: string } | string;
    };
    detail =
      typeof parsed.error === "string"
        ? parsed.error
        : (parsed.error?.message ?? "");
  } catch {
    detail = body;
  }
  detail = detail.replace(/\s+/g, " ").trim().slice(0, 300);

  const lead =
    status === 401
      ? `${providerName} rejected the key.`
      : status === 403
        ? `${providerName} refused the request.`
        : status === 404
          ? `${providerName} does not know that model or address.`
          : status === 429
            ? `${providerName} is rate limiting this key.`
            : status >= 500
              ? `${providerName} had a problem (HTTP ${status}).`
              : `${providerName} answered HTTP ${status}.`;
  return detail ? `${lead} ${detail}` : lead;
}
