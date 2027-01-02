// @vitest-environment node
import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LlamaServerProvider } from "../LlamaServerProvider";
import { ranOutOfGpuMemory } from "./serverExit";

// A stand-in server: out of GPU memory with a draft head (or always), else up.
// With STAND_IN_CRASH the draft head fits, and the first reply runs out
const SERVER = `#!${process.execPath}
const fs = require("fs");
const args = process.argv.slice(2);
if (args.includes("--help")) {
  console.log("--spec-type [none|ngram-mod" + (process.env.STAND_IN_OLD ? "]" : "|draft-mtp]"));
  process.exit(0);
}
fs.appendFileSync(process.env.STAND_IN_LOG, args.join(" ") + "\\n");
const drafts = args.includes("draft-mtp");
const crash = process.env.STAND_IN_CRASH;
if (drafts && process.env.STAND_IN_BROKEN) {
  console.error("failed to create MTP context");
  process.exit(1);
}
if ((drafts && !crash) || process.env.STAND_IN_FULL) {
  console.error("cudaMalloc failed: out of memory");
  process.exit(1);
}
require("http").createServer((req, res) => {
  if (req.url.includes("completions")) {
    if (crash === "always" || (crash && drafts)) {
      console.error("CUDA error: out of memory");
      // KILL, not abort(): Ubuntu shows a crash notice for that
      return setTimeout(() => process.kill(process.pid, "SIGKILL"), 50);
    }
    res.setHeader("content-type", "text/event-stream");
    res.write('data: {"choices":[{"delta":{"content":"Hello"}}]}\\n\\n');
    res.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\\n\\n');
    return res.end("data: [DONE]\\n\\n");
  }
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(req.url === "/props"
    ? { default_generation_settings: { n_ctx: 32768 } }
    : { data: [{ meta: { n_ctx_train: 65536 } }] }));
}).listen(Number(args[args.indexOf("--port") + 1]), "127.0.0.1");
`;

// Windows starts no scripts by their first line
describe.skipIf(process.platform === "win32")("a draft head", () => {
  let dir: string;
  let server: LlamaServerProvider;
  const starts = () =>
    fs.readFileSync(path.join(dir, "starts.log"), "utf8").trim().split("\n");
  const load = () =>
    server.load({
      modelPath: "m-mtp.gguf",
      contextSize: 32768,
      systemPrompt: "",
      placement: { allLayersOnGpu: true, ubatchSize: 128 },
      speculative: { type: "draft-mtp", draftMax: 1 },
    });

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "shield-draft-"));
    const binary = path.join(dir, "llama-server");
    fs.writeFileSync(binary, SERVER, { mode: 0o755 });
    vi.stubEnv("SHIELD_LLAMA_SERVER", binary);
    vi.stubEnv("STAND_IN_LOG", path.join(dir, "starts.log"));
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    server = new LlamaServerProvider();
  });

  afterEach(async () => {
    await server.stop();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("is left out when the GPU has no room for it", async () => {
    await load();
    expect(server.isRunning()).toBe(true);
    expect(starts()).toHaveLength(2);
    expect(starts()[1]).toContain("--spec-type ngram-mod");
    expect(starts()[1]).not.toContain("--spec-draft");
  });

  it("is left out by a llama-server too old to know it", async () => {
    vi.stubEnv("STAND_IN_OLD", "1");
    await load();
    expect(server.isRunning()).toBe(true);
    expect(starts()).toHaveLength(1);
    expect(starts()[0]).not.toContain("--spec-draft");
  });

  it("is left out when the server does not start with it", async () => {
    vi.stubEnv("STAND_IN_BROKEN", "1");
    await load();
    expect(server.isRunning()).toBe(true);
    expect(starts()).toHaveLength(2);
    expect(starts()[1]).not.toContain("--spec-draft");
  });

  it("tells a model that did not fit from other failures", () => {
    // The server's own lines, 2026-12-30
    expect(
      ranOutOfGpuMemory(
        "0.01.754.449 E ggml_backend_cuda_buffer_type_alloc_buffer: allocating 77.27 MiB on device 0: cudaMalloc failed: out of memory"
      )
    ).toBe(true);
    expect(
      ranOutOfGpuMemory("error: unknown argument: --spec-draft-n-max")
    ).toBe(false);
  });

  it("is left out after the server runs out of memory during a reply", async () => {
    vi.stubEnv("STAND_IN_CRASH", "once");
    await load();
    expect(starts()).toHaveLength(1);
    expect(await server.chat("Hi")).toBe("Hello");
    expect(starts()).toHaveLength(2);
    expect(starts()[1]).not.toContain("--spec-draft");
    // Still off for the next message
    expect(await server.chat("Hi again")).toBe("Hello");
    expect(starts()).toHaveLength(2);
  });

  it("says so when the server also stops after the restart", async () => {
    vi.stubEnv("STAND_IN_CRASH", "always");
    await load();
    await expect(server.chat("Hi")).rejects.toThrow(/also after a restart/);
    expect(starts()).toHaveLength(2);
  });

  it("does not hide that the model itself does not fit", async () => {
    vi.stubEnv("STAND_IN_FULL", "1");
    await expect(load()).rejects.toThrow(/not enough free graphics memory/);
    expect(starts()).toHaveLength(2);
  });
});
