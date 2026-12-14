/** A request to a remote provider: its address, body and headers */

import { thinksAnyway } from "./endpointQuirks.js";

import type { RemoteEndpoint } from "./remoteEndpoint.js";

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
