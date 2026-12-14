/** Providers that think when asked not to, or think too long, remembered per endpoint */

import type { RemoteEndpoint } from "./remoteEndpoint.js";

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
