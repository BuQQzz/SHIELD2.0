/** Starting llama-server once and waiting until it answers: a layer of LlamaServerProvider */

import { spawn, type ChildProcess } from "child_process";
import fs from "fs";
import net from "net";
import {
  buildServerArgs,
  serverEnv,
  defaultThreads,
  readServerHelp,
  resolveSpeculative,
} from "./launch.js";
import { LOG_TAIL_LINES, STARTUP_TIMEOUT_MS } from "./limits.js";
import { appendServerLog } from "./diagnostics.js";
import { SessionState, type ServerLoadOptions } from "./sessionState.js";
import {
  hasEnded,
  OutOfGpuMemory,
  ranOutOfGpuMemory,
  ServerEndedEarly,
} from "./serverExit.js";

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

export abstract class ServerLaunch extends SessionState {
  abstract stop(): Promise<void>;

  /** One start of the server, with these options */
  protected async launch(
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
    this.gpuFull = false;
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
        this.gpuFull ||= ranOutOfGpuMemory(line);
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
      if (hasEnded(child)) {
        if (this.gpuFull) throw new OutOfGpuMemory();
        throw new ServerEndedEarly(
          `llama-server exited during startup (code ${child.exitCode ?? child.signalCode}):\n` +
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
