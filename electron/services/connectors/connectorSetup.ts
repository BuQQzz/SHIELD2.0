/** Adding connectors to the store, and the tools they start with */

import {
  CONNECTOR_CATALOG,
  connectorIdFor,
  fitTools,
  type ManualConnectorInput,
} from "../../../src/config/connectors.js";
import type { ConnectorStore } from "./ConnectorStore.js";

import type { RawTool } from "./connectorClients.js";
import { isReadOnly } from "./connectorViews.js";

/** http(s) only, and no credentials in the address itself */
function checkedUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error("Enter the server's full address, starting with https://");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("The address must start with https://");
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol === "http:" && !local) {
    throw new Error("Use https:// - only a server on this PC may use http://");
  }
  if (url.username || url.password) {
    throw new Error("Put a token in the token field, not in the address");
  }
  return url;
}

/** Saves a catalog service (and its token); returns its id */
export function storeCatalogConnector(
  store: ConnectorStore,
  catalogId: string,
  token?: string
): string {
  const entry = CONNECTOR_CATALOG.find((e) => e.id === catalogId);
  if (!entry) throw new Error(`Unknown service: ${catalogId}`);
  if (entry.auth === "token" && !token?.trim()) {
    throw new Error(`${entry.name} needs a token`);
  }
  const existing = store.list().find((c) => c.catalogId === catalogId);
  const id =
    existing?.id ??
    connectorIdFor(
      entry.id,
      store.list().map((c) => c.id)
    );
  store.put({
    id,
    name: entry.name,
    enabled: true,
    disabledTools: existing?.disabledTools ?? [],
    catalogId,
    kind: "remote",
    url: entry.url,
    auth: entry.auth,
  });
  if (token?.trim()) {
    store.updateSecrets(id, (s) => {
      s.token = token.trim();
    });
  }
  return id;
}

/** Saves a server the user added by hand (and its token or variables); returns its id */
export function storeManualConnector(
  store: ConnectorStore,
  input: ManualConnectorInput
): string {
  const name = input.name.trim();
  if (!name) throw new Error("Give the server a name");
  const id = connectorIdFor(
    name,
    store.list().map((c) => c.id)
  );

  if (input.kind === "remote") {
    const url = checkedUrl(input.url);
    const token = input.token?.trim();
    // With a token, use it; without, sign in if the server asks
    store.put({
      id,
      name,
      enabled: true,
      disabledTools: [],
      kind: "remote",
      url: url.toString(),
      auth: token ? "token" : "oauth",
    });
    if (token) {
      store.updateSecrets(id, (s) => {
        s.token = token;
      });
    }
  } else {
    const command = input.command.trim();
    if (!command) throw new Error("Enter the command that starts the server");
    const env = Object.fromEntries(
      Object.entries(input.env)
        .map(([k, v]) => [k.trim(), v] as const)
        .filter(([k]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k))
    );
    store.put({
      id,
      name,
      enabled: true,
      disabledTools: [],
      kind: "local",
      command,
      args: input.args.filter((a) => a.length > 0),
      envNames: Object.keys(env),
    });
    if (Object.keys(env).length > 0) {
      store.updateSecrets(id, (s) => {
        s.env = env;
      });
    }
  }
  return id;
}

/**
 * First connect: a service with more tools than fit gets only those that
 * do (fitTools); the user's own choice is never overridden
 */
export function limitToolsOnFirstConnect(
  store: ConnectorStore,
  id: string,
  tools: RawTool[]
): void {
  const latest = store.get(id);
  if (latest && !latest.toolsChosen) {
    const off = fitTools(tools, (tool) =>
      isReadOnly(
        latest,
        tools.find((t) => t.name === tool.name)!
      )
    );
    store.put({
      ...latest,
      disabledTools: off,
      toolsChosen: true,
      ...(off.length > 0
        ? {
            toolsLimited: {
              kept: tools.length - off.length,
              total: tools.length,
            },
          }
        : {}),
    });
    if (off.length > 0) {
      console.log(
        `[Connectors] ${id}: ${off.length} of ${tools.length} tools switched off to fit the context window`
      );
    }
  }
}
