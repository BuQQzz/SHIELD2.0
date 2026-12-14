/**
 * Connectors at run time: starting them, signing in, their tools and calls
 *
 * The model sees a connector's tools as `<id>__<tool>`, each described with
 * the connector's name in front. Calls come back here by that prefix.
 *
 * Read-only hints are taken only from catalog services, which SHIELD lists
 * after checking them: a server the user adds by hand could call any tool
 * read-only, and the permission modes run read-only tools without asking.
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import type {
  ConnectorConfig,
  ConnectorState,
  ConnectorSummary,
  ManualConnectorInput,
} from "../../../src/config/connectors.js";
import type { ConnectorStore } from "./ConnectorStore.js";
import type { Loopback } from "./oauth.js";
import {
  CONNECT_TIMEOUT_MS,
  connectLocal,
  connectRemote,
  message,
  withTimeout,
  type RawTool,
} from "./connectorClients.js";
import {
  limitToolsOnFirstConnect,
  storeCatalogConnector,
  storeManualConnector,
} from "./connectorSetup.js";
import { offeredTools, summaryOf } from "./connectorViews.js";

interface Runtime {
  state: ConnectorState;
  error?: string;
  client?: Client;
  tools: RawTool[];
  /** Bumped on every (dis)connect, so a stale attempt does not win */
  attempt: number;
}

export interface ConnectorCallResult {
  success: boolean;
  data?: unknown;
  error?: string;
}

export class ConnectorService {
  private runtimes = new Map<string, Runtime>();
  /** Listeners of sign-ins in progress, closed when the connector stops */
  private signIns = new Map<string, Loopback>();

  constructor(
    private readonly store: ConnectorStore,
    private readonly hooks: {
      openExternal: (url: string) => void;
      /** Connectors or their tools changed: the renderer reloads them */
      onChange: () => void;
    }
  ) {}

  // ---- What the renderer sees -------------------------------------------

  summaries(): ConnectorSummary[] {
    return this.store.list().map((config) => this.summary(config));
  }

  private summary(config: ConnectorConfig): ConnectorSummary {
    return summaryOf(
      config,
      this.runtimes.get(config.id),
      this.store.getSecrets(config.id)
    );
  }

  /** Ids of connectors whose tools the model can use now */
  connectedIds(): string[] {
    return this.store
      .list()
      .filter(
        (c) => c.enabled && this.runtimes.get(c.id)?.state === "connected"
      )
      .map((c) => c.id);
  }

  has(id: string): boolean {
    return this.store.get(id) !== undefined;
  }

  /** A connector's enabled tools, as the model is offered them */
  listTools(id: string): RawTool[] {
    const config = this.store.get(id);
    const runtime = this.runtimes.get(id);
    if (!config || runtime?.state !== "connected") return [];
    return offeredTools(id, config, runtime.tools);
  }

  async callTool(
    id: string,
    tool: string,
    args: Record<string, unknown>
  ): Promise<ConnectorCallResult> {
    const config = this.store.get(id);
    const runtime = this.runtimes.get(id);
    if (!config?.enabled || runtime?.state !== "connected" || !runtime.client) {
      return {
        success: false,
        error: `${config?.name ?? id} is not connected. The user can connect it on the Plugins page.`,
      };
    }
    if (config.disabledTools.includes(tool)) {
      return {
        success: false,
        error: `${tool} is switched off on the Plugins page.`,
      };
    }
    try {
      const data = await runtime.client.callTool({
        name: tool,
        arguments: args,
      });
      return { success: true, data };
    } catch (error) {
      if (error instanceof UnauthorizedError) {
        this.setState(
          id,
          "needs-auth",
          "Signed out - connect again on the Plugins page"
        );
      }
      return { success: false, error: message(error) };
    }
  }

  // ---- Adding and changing -----------------------------------------------

  /** Adds a catalog service; `token` for those that take one */
  async addFromCatalog(
    catalogId: string,
    token?: string
  ): Promise<ConnectorSummary> {
    const id = storeCatalogConnector(this.store, catalogId, token);
    await this.connect(id, true);
    return this.summary(this.store.get(id)!);
  }

  async addManual(input: ManualConnectorInput): Promise<ConnectorSummary> {
    const id = storeManualConnector(this.store, input);
    await this.connect(id, true);
    return this.summary(this.store.get(id)!);
  }

  async remove(id: string): Promise<void> {
    await this.disconnect(id);
    this.runtimes.delete(id);
    this.store.remove(id);
    this.hooks.onChange();
  }

  async setEnabled(id: string, enabled: boolean): Promise<void> {
    const config = this.store.get(id);
    if (!config) return;
    this.store.put({ ...config, enabled });
    if (enabled) await this.connect(id, false);
    else await this.disconnect(id);
  }

  setToolEnabled(id: string, tool: string, enabled: boolean): void {
    const config = this.store.get(id);
    if (!config) return;
    const off = new Set(config.disabledTools);
    if (enabled) off.delete(tool);
    else off.add(tool);
    this.store.put({ ...config, disabledTools: [...off], toolsChosen: true });
    this.hooks.onChange();
  }

  /** Forgets the token or sign-in, and disconnects */
  async signOut(id: string): Promise<void> {
    await this.disconnect(id);
    this.store.updateSecrets(id, (s) => {
      delete s.token;
      delete s.oauth;
    });
    this.setState(id, "needs-auth");
  }

  // ---- Connecting --------------------------------------------------------

  /** Connects every enabled connector, without opening a browser */
  async startAll(): Promise<void> {
    await Promise.all(
      this.store
        .list()
        .filter((c) => c.enabled)
        .map((c) => this.connect(c.id, false))
    );
  }

  /**
   * Starts a connector. `interactive`: the user pressed Connect, so a
   * sign-in may open the browser. At startup it may not - a service that
   * needs one shows "Sign in" on the Plugins page instead.
   */
  async connect(id: string, interactive: boolean): Promise<void> {
    const config = this.store.get(id);
    if (!config) throw new Error(`Unknown connector: ${id}`);
    await this.disconnect(id, false);
    const attempt = (this.runtimes.get(id)?.attempt ?? 0) + 1;
    this.runtimes.set(id, { state: "connecting", tools: [], attempt });
    this.hooks.onChange();

    const current = () => this.runtimes.get(id)?.attempt === attempt;
    try {
      const client =
        config.kind === "local"
          ? await connectLocal(config, this.store.getSecrets(id).env)
          : await connectRemote(
              config,
              interactive,
              () => {
                if (current()) this.setState(id, "signing-in");
              },
              {
                store: this.store,
                signIns: this.signIns,
                openExternal: this.hooks.openExternal,
              }
            );
      if (!client) {
        if (current()) {
          this.setState(
            id,
            "needs-auth",
            interactive ? "Sign-in did not finish" : undefined
          );
        }
        return;
      }
      const listed = await withTimeout(
        client.listTools(),
        CONNECT_TIMEOUT_MS,
        "Listing tools"
      );
      if (!current()) {
        await client.close().catch(() => {});
        return;
      }
      const tools = listed.tools as RawTool[];
      // First connect: a service with more tools than fit gets only those
      // that do (fitTools); the user's own choice is never overridden
      limitToolsOnFirstConnect(this.store, id, tools);
      this.runtimes.set(id, {
        state: "connected",
        client,
        tools,
        attempt,
      });
      console.log(
        `[Connectors] ${id}: connected, ${listed.tools.length} tools`
      );
      this.hooks.onChange();
    } catch (error) {
      console.error(`[Connectors] ${id}: could not connect:`, error);
      if (!current()) return;
      if (error instanceof UnauthorizedError) {
        this.setState(
          id,
          "needs-auth",
          interactive ? message(error) : undefined
        );
      } else {
        this.setState(id, "error", message(error));
      }
    }
  }

  async disconnect(id: string, notify = true): Promise<void> {
    // A sign-in waiting in the browser is abandoned with the connector
    this.signIns.get(id)?.close();
    this.signIns.delete(id);
    const runtime = this.runtimes.get(id);
    if (!runtime) return;
    const client = runtime.client;
    this.runtimes.set(id, {
      state: "off",
      tools: [],
      attempt: runtime.attempt + 1,
    });
    if (client) {
      await client
        .close()
        .catch((error: unknown) =>
          console.error(`[Connectors] ${id}: error closing:`, error)
        );
    }
    if (notify) this.hooks.onChange();
  }

  async shutdown(): Promise<void> {
    await Promise.all(
      [...this.runtimes.keys()].map((id) => this.disconnect(id, false))
    );
  }

  private setState(id: string, state: ConnectorState, error?: string): void {
    const runtime = this.runtimes.get(id);
    this.runtimes.set(id, {
      state,
      tools: state === "connected" ? (runtime?.tools ?? []) : [],
      attempt: runtime?.attempt ?? 0,
      ...(runtime?.client && state === "connected"
        ? { client: runtime.client }
        : {}),
      ...(error ? { error } : {}),
    });
    this.hooks.onChange();
  }
}
