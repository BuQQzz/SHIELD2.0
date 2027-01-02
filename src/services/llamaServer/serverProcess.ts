/** Loading, stopping and restarting the server: a layer of LlamaServerProvider */

import fs from "fs";
import { findLlamaServer } from "./launch.js";
import type { RemoteEndpoint } from "../remote/remoteEndpoint.js";
import type { RequestStatus, RescueAction } from "./rescue.js";
import { testWindow } from "./limits.js";
import { appendServerLog } from "./diagnostics.js";
import type { ServerLoadOptions } from "./sessionState.js";
import { ServerLaunch } from "./serverLaunch.js";
import {
  endProcess,
  hasEnded,
  OutOfGpuMemory,
  ServerEndedEarly,
  waitForEnd,
} from "./serverExit.js";

export abstract class ServerProcess extends ServerLaunch {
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

  /**
   * Whether the local server ended by itself. `waitMs`: a broken connection
   * can be noticed a moment before the end of the process. At 36K with its
   * draft head, Bonsai 2.5 loaded and ran out of GPU memory on its first
   * reply (2026-12-30).
   */
  protected async serverDied(waitMs = 0): Promise<boolean> {
    const child = this.owner().process;
    if (!child || this.endpoint) return false;
    return waitMs === 0 ? hasEnded(child) : waitForEnd(child, waitMs);
  }

  /** Spawn the server and wait until it answers; the chat is left as it is */
  protected async start(
    binary: string,
    options: ServerLoadOptions
  ): Promise<void> {
    try {
      await this.launch(binary, options);
    } catch (error) {
      if (
        !(error instanceof ServerEndedEarly) ||
        options.speculative?.type !== "draft-mtp"
      ) {
        throw error;
      }
      // Another program may hold the little room the draft head needs: the
      // model runs without it
      console.warn(
        `[LlamaServer] ${error instanceof OutOfGpuMemory ? "No room on the GPU for the draft head" : "Did not start with the draft head"}, starting without it`
      );
      await this.launch(binary, {
        ...options,
        speculative: { type: "ngram-mod" },
      });
    }
  }

  /** Stop the server and free its VRAM and RAM */
  async stop(): Promise<void> {
    this.abortController?.abort();
    if (this.parent) return;
    this.remote = null;
    const child = this.process;
    this.process = null;
    this.contextSize = 0;
    if (!child || hasEnded(child)) return;

    await endProcess(child);
    if (this.pidFile) fs.rmSync(this.pidFile, { force: true });
    console.log("[LlamaServer] Stopped");
  }

  /**
   * Synchronous last resort for process exit, when awaiting is impossible:
   * quitting the app comes here, not to stop(). SIGKILL, as a frozen server
   * ignored SIGTERM and stayed on the GPU (2026-12-29); it has nothing to save
   */
  killNow(): void {
    if (this.parent) return;
    if (this.process && !hasEnded(this.process)) {
      this.process.kill("SIGKILL");
    }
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
    const binary = findLlamaServer();
    if (!this.loadOptions || !binary) {
      throw new Error("No model loaded. Call loadModel() first");
    }
    if (this.gpuFull && this.loadOptions.speculative?.type === "draft-mtp") {
      // It fitted, then ran out while answering: without the draft head
      // there is room to spare, and it stays off until the model is loaded
      this.loadOptions = {
        ...this.loadOptions,
        speculative: { type: "ngram-mod" },
      };
    }
    const options = this.loadOptions;
    this.restarting = (async () => {
      console.log("[LlamaServer] Restarting the server");
      appendServerLog("[SHIELD] restarting llama-server");
      const child = this.process;
      this.process = null;
      if (child) await endProcess(child);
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
}
