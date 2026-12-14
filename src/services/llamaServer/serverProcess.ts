/** Starting, stopping and restarting the server: a layer of LlamaServerProvider */

import { spawn, type ChildProcess } from "child_process";
import fs from "fs";
import net from "net";
import {
  buildServerArgs,
  serverEnv,
  defaultThreads,
  findLlamaServer,
  readServerHelp,
  resolveSpeculative,
} from "./launch.js";
import type { RemoteEndpoint } from "../remote/remoteEndpoint.js";
import type { RequestStatus, RescueAction } from "./rescue.js";
import { LOG_TAIL_LINES, STARTUP_TIMEOUT_MS, testWindow } from "./limits.js";
import { appendServerLog } from "./diagnostics.js";
import { SessionState, type ServerLoadOptions } from "./sessionState.js";

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        typeof address === "object" && address
          ? resolve(address.port)
          : reject(new Error("No free port"))
      );
    });
  });
}

export abstract class ServerProcess extends SessionState {
  /**
   * Start the server for a model; resolves once it answers /health.
   * Stops any server this provider already runs.
   */
  async load(options: ServerLoadOptions): Promise<void> {
    if (this.parent) throw new Error("A forked session cannot start a server");
    await this.stop();

    const binary = findLlamaServer();
    if (!binary) {
      throw new Error(
        `${process.platform === "win32" ? "llama-server.exe" : "llama-server"} was not found. ` +
          "Install it from Settings › Runtime, or set SHIELD_LLAMA_SERVER to a llama.cpp build with --fit."
      );
    }

    this.systemPrompt = options.systemPrompt;
    this.reasoningEffort = options.reasoningEffort;
    this.presencePenalty = options.presencePenalty;
    this.history = [];
    this.thoughtFloor = 0;
    this.capsule = null;
    this.capsuleReplacedEntries = 0;
    this.savedCapsule = null;
    this.loadOptions = options;
    await this.start(binary, options);
  }

  /**
   * Use a hosted model instead of starting a server. Nothing runs on this
   * machine; the window is the model's, and the chat is managed against it
   * as it is for a local server.
   */
  async attach(endpoint: RemoteEndpoint, systemPrompt: string): Promise<void> {
    if (this.parent) throw new Error("A forked session cannot attach");
    await this.stop();

    this.remote = endpoint;
    this.loadOptions = null;
    this.contextSize = testWindow() ?? endpoint.contextSize;
    this.trainContextSize = this.contextSize;
    this.systemPrompt = systemPrompt;
    this.history = [];
    this.thoughtFloor = 0;
    this.capsule = null;
    this.capsuleReplacedEntries = 0;
    this.savedCapsule = null;
    this.lastServedBy = null;
    console.log(
      `[Remote] Using ${endpoint.model} on ${endpoint.providerName}, ` +
        `context ${endpoint.contextSize}` +
        (endpoint.requireZdr ? ", zero data retention required" : "")
    );
  }

  /** Spawn the server and wait until it answers; the chat is left as it is */
  protected async start(
    binary: string,
    options: ServerLoadOptions
  ): Promise<void> {
    const port = await freePort();
    // Only a build that lists an option gets it (readServerHelp)
    const { speculative, note } = resolveSpeculative(
      options.speculative,
      options.speculative?.type === "draft-mtp"
        ? await readServerHelp(binary)
        : null
    );
    if (note) console.warn(`[LlamaServer] ${note}`);
    const args = buildServerArgs({
      modelPath: options.modelPath,
      contextSize: options.contextSize,
      port,
      threads: defaultThreads(),
      speculative,
      placement: options.placement,
      reasoningBudget: options.reasoningBudget,
      minP: options.minP,
    });
    console.log(`[LlamaServer] Starting ${binary} ${args.join(" ")}`);

    this.logTail = [];
    // Never `detached`: on Windows libuv puts attached children in a job
    // object that kills them when SHIELD's main process dies, even from a
    // crash or Task Manager (verified 2026-09-24). That is what keeps a
    // hard-killed SHIELD from leaving ~22 GB committed to an orphaned server.
    const child = spawn(binary, args, {
      windowsHide: true,
      env: serverEnv(options.placement),
    });
    this.process = child;
    this.baseUrl = `http://127.0.0.1:${port}`;
    this.pidFile = options.pidFile;
    if (this.pidFile && child.pid) {
      fs.writeFileSync(this.pidFile, String(child.pid));
    }

    const record = (data: Buffer) => {
      for (const line of data.toString().split(/\r?\n/)) {
        if (!line.trim()) continue;
        appendServerLog(line);
        this.logTail.push(line);
        if (this.logTail.length > LOG_TAIL_LINES) this.logTail.shift();
      }
    };
    child.stdout?.on("data", record);
    child.stderr?.on("data", record);

    try {
      await this.waitUntilReady(child);
    } catch (error) {
      await this.stop();
      throw error;
    }

    const props = (await this.get("/props")) as {
      default_generation_settings?: { n_ctx?: number };
    };
    this.contextSize =
      props.default_generation_settings?.n_ctx ?? options.contextSize;
    const models = (await this.get("/v1/models")) as {
      data?: { meta?: { n_ctx_train?: number } }[];
    };
    this.trainContextSize =
      models.data?.[0]?.meta?.n_ctx_train ?? this.contextSize;
    console.log(
      `[LlamaServer] Ready on port ${port}, context ${this.contextSize}`
    );
  }

  protected async waitUntilReady(child: ChildProcess): Promise<void> {
    const started = Date.now();
    while (Date.now() - started < STARTUP_TIMEOUT_MS) {
      if (child.exitCode !== null) {
        throw new Error(
          `llama-server exited during startup (code ${child.exitCode}):\n` +
            this.logTail.slice(-8).join("\n")
        );
      }
      try {
        const response = await fetch(`${this.baseUrl}/health`);
        if (response.ok) return;
      } catch {
        // Not listening yet
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error("llama-server did not become ready in time");
  }

  /** Stop the server and free its VRAM and RAM */
  async stop(): Promise<void> {
    this.abortController?.abort();
    if (this.parent) return;
    this.remote = null;
    const child = this.process;
    this.process = null;
    this.contextSize = 0;
    if (!child || child.exitCode !== null) return;

    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 5000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
      child.kill();
    });
    if (this.pidFile) fs.rmSync(this.pidFile, { force: true });
    console.log("[LlamaServer] Stopped");
  }

  /** Synchronous last resort for process exit, when awaiting is impossible */
  killNow(): void {
    if (this.parent) return;
    if (this.process && this.process.exitCode === null) this.process.kill();
    if (this.pidFile) fs.rmSync(this.pidFile, { force: true });
  }

  /**
   * Kill the server and start it again on the same model, keeping every
   * session's chat: for a server that froze mid-reply (rescue.ts). A second
   * caller waits for the restart already under way.
   */
  async restartServer(): Promise<void> {
    if (this.parent) return this.parent.restartServer();
    // A hosted model has no process to restart: the message is sent again
    if (this.remote) return;
    if (this.restarting) return this.restarting;
    const options = this.loadOptions;
    const binary = findLlamaServer();
    if (!options || !binary) {
      throw new Error("No model loaded. Call loadModel() first");
    }
    this.restarting = (async () => {
      console.log("[LlamaServer] Restarting the server");
      appendServerLog("[SHIELD] restarting llama-server");
      const child = this.process;
      this.process = null;
      if (child && child.exitCode === null) {
        await new Promise<void>((resolve) => {
          // A frozen decode loop may never act on SIGTERM
          const force = setTimeout(() => child.kill("SIGKILL"), 3000);
          child.once("exit", () => {
            clearTimeout(force);
            resolve();
          });
          child.kill();
        });
      }
      await this.start(binary, options);
    })().finally(() => {
      this.restarting = null;
    });
    return this.restarting;
  }

  /**
   * Cut off the request in progress, of whichever session, and handle it as
   * the user chose (rescue.ts). False when nothing is running.
   */
  rescue(action: RescueAction): boolean {
    const session = this.owner().inFlight?.session;
    if (!session?.rescueController) return false;
    // Skip ends an agent's step. The bar offered it for an agent's request;
    // by the click the orchestrator's may be the one running
    if (action === "skip" && !session.parent) return false;
    session.rescueAction = action;
    session.rescueController.abort();
    return true;
  }

  /** The request in progress on this server, for the stuck bar */
  requestStatus(): RequestStatus | null {
    const flight = this.owner().inFlight;
    if (!flight) return null;
    const now = Date.now();
    return {
      agent: flight.session.parent !== null,
      phase: flight.phase,
      elapsedMs: now - flight.startedAt,
      idleMs: now - flight.lastProgressAt,
      ...(flight.session.endpoint ? { hosted: true } : {}),
    };
  }

  protected async get(route: string): Promise<unknown> {
    const response = await fetch(`${this.baseUrl}${route}`);
    if (!response.ok) throw new Error(`${route}: HTTP ${response.status}`);
    return response.json();
  }

  protected async post(route: string, body: unknown): Promise<unknown> {
    const response = await fetch(`${this.baseUrl}${route}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      throw new Error(
        `${route}: HTTP ${response.status} ${await response.text()}`
      );
    }
    return response.json();
  }
}
