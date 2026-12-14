/** Starting a connector's server and signing in to it: on this PC, or online */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StdioClientTransport,
  getDefaultEnvironment,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import os from "os";
import type { ConnectorConfig } from "../../../src/config/connectors.js";
import type { ConnectorStore } from "./ConnectorStore.js";
import { ConnectorOAuth, startLoopback, type Loopback } from "./oauth.js";

/** Long enough to sign in, pick an account and approve */
export const SIGN_IN_TIMEOUT_MS = 5 * 60_000;
export const CONNECT_TIMEOUT_MS = 30_000;
/** Keeps a server's error message readable in the Plugins page */
const MAX_ERROR = 300;

export interface RawTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean };
}

export function message(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.length > MAX_ERROR ? `${text.slice(0, MAX_ERROR)}...` : text;
}

export function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  what: string
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} timed out`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

export function newClient(): Client {
  return new Client({ name: "shield", version: "1.0.0" }, { capabilities: {} });
}

/** Starts a server on this PC; `env`: its saved variables */
export async function connectLocal(
  config: Extract<ConnectorConfig, { kind: "local" }>,
  env: Record<string, string> | undefined
): Promise<Client> {
  const transport = new StdioClientTransport({
    command: config.command,
    args: config.args,
    env: {
      ...getDefaultEnvironment(),
      ...(env ?? {}),
    },
    cwd: os.homedir(),
    stderr: "pipe",
  });
  let stderr = "";
  transport.stderr?.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString()).slice(-2000);
  });
  const client = newClient();
  try {
    await withTimeout(
      client.connect(transport),
      CONNECT_TIMEOUT_MS,
      "Starting the server"
    );
  } catch (error) {
    await transport.close().catch(() => {});
    const detail = stderr.trim().split("\n").slice(-3).join(" ");
    throw new Error(detail ? `${message(error)}: ${detail}` : message(error));
  }
  return client;
}

/**
 * Connects to an online server, signing in first if it asks and someone
 * is there to. Null when it needs a sign-in that did not happen.
 */
export async function connectRemote(
  config: Extract<ConnectorConfig, { kind: "remote" }>,
  interactive: boolean,
  onSigningIn: () => void,
  ctx: {
    store: ConnectorStore;
    /** Sign-ins in progress, closed when the connector stops */
    signIns: Map<string, Loopback>;
    openExternal: (url: string) => void;
  }
): Promise<Client | null> {
  const url = new URL(config.url);
  const secrets = ctx.store.getSecrets(config.id);
  const headers: Record<string, string> = secrets.token
    ? { Authorization: `Bearer ${secrets.token}` }
    : {};

  if (config.auth !== "oauth") {
    return openRemote(url, { requestInit: { headers } });
  }

  const loopback = interactive
    ? await startLoopback(secrets.oauth?.redirectPort)
    : null;
  if (loopback) ctx.signIns.set(config.id, loopback);
  try {
    const port = loopback?.port ?? secrets.oauth?.redirectPort ?? 0;
    const provider = new ConnectorOAuth(
      config.id,
      ctx.store,
      port,
      interactive ? ctx.openExternal : null
    );
    try {
      return await openRemote(url, { authProvider: provider });
    } catch (error) {
      if (
        !(error instanceof UnauthorizedError) ||
        !loopback ||
        !provider.authorizationUrl
      ) {
        if (error instanceof UnauthorizedError && !interactive) return null;
        throw error;
      }
    }
    onSigningIn();
    const code = await loopback.waitForCode(
      () => provider.pendingState,
      SIGN_IN_TIMEOUT_MS
    );
    const finishing = new StreamableHTTPClientTransport(url, {
      authProvider: provider,
    });
    await finishing.finishAuth(code);
    return await openRemote(url, { authProvider: provider });
  } finally {
    loopback?.close();
    if (loopback && ctx.signIns.get(config.id) === loopback) {
      ctx.signIns.delete(config.id);
    }
  }
}

/** Streamable HTTP, or the older SSE transport for addresses ending in /sse */
export async function openRemote(
  url: URL,
  options: ConstructorParameters<typeof StreamableHTTPClientTransport>[1]
): Promise<Client> {
  const sse = /\/sse\/?$/.test(url.pathname);
  const transport: Transport = sse
    ? new SSEClientTransport(url, options)
    : new StreamableHTTPClientTransport(url, options);
  const client = newClient();
  try {
    await withTimeout(
      client.connect(transport),
      CONNECT_TIMEOUT_MS,
      "Connecting"
    );
  } catch (error) {
    await transport.close().catch(() => {});
    throw error;
  }
  return client;
}
