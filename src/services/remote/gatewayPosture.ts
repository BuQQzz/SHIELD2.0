/** What a gateway says about how it handled a request, and its errors in plain words */

import type { RemoteEndpoint } from "./remoteEndpoint.js";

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
