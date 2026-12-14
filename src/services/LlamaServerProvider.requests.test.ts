// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LlamaServerProvider } from "./LlamaServerProvider";
import { STALL_MS } from "./llamaServer/limits";

interface SentRequest {
  stream?: boolean;
  messages: { role: string; content: string }[];
  tools?: { function: { name: string } }[];
}

/**
 * A provider wired to a fake llama-server: streamed requests get `reply`,
 * others (the note before a summary) get `note`
 */
function connected(contextSize: number, note = "", reply = "ok") {
  const provider = new LlamaServerProvider();
  Object.assign(provider, {
    process: { exitCode: null },
    baseUrl: "http://server",
    contextSize,
  });
  const sent: SentRequest[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as SentRequest;
      sent.push(body);
      if (!body.stream) {
        return Response.json({ choices: [{ message: { content: note } }] });
      }
      const events = [
        { choices: [{ delta: { content: reply } }] },
        { choices: [], usage: { prompt_tokens: 100, completion_tokens: 5 } },
      ];
      return new Response(
        [...events.map((e) => `data: ${JSON.stringify(e)}`), "data: [DONE]"]
          .map((line) => `${line}\n\n`)
          .join("")
      );
    })
  );
  return { provider, sent };
}

describe("LlamaServerProvider thinking in circles, asked not to think", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("resends once: a model that thinks anyway is not dropped again", async () => {
    const provider = new LlamaServerProvider();
    Object.assign(provider, {
      process: { exitCode: null },
      baseUrl: "http://server",
      contextSize: 32768,
    });
    const loop =
      "Let me draft models.py again. Actually the first draft was fine. ";
    let requests = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        requests++;
        const resend = requests > 1;
        const encoder = new TextEncoder();
        const event = (delta: object) =>
          encoder.encode(
            `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`
          );
        // Thinks in circles both times; the resend ends after a while,
        // as a hosted reply does at its limit
        return new Response(
          new ReadableStream({
            start(controller) {
              let sent = 0;
              const timer = setInterval(() => {
                if (resend && sent++ > 40) {
                  clearInterval(timer);
                  controller.enqueue(event({ content: "Writing models.py." }));
                  controller.close();
                  return;
                }
                controller.enqueue(event({ reasoning_content: loop }));
              }, 1);
              init.signal?.addEventListener("abort", () => {
                clearInterval(timer);
                controller.error(new DOMException("aborted", "AbortError"));
              });
            },
          })
        );
      })
    );

    expect(await provider.chat("next step?")).toBe("Writing models.py.");
    expect(requests).toBe(2);
  });
});

describe("LlamaServerProvider SHIELD_SERVER_LOG", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("notes each request in the file it names, and nothing without it", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shield-log-"));
    const file = path.join(dir, "server.log");
    vi.stubEnv("SHIELD_SERVER_LOG", file);
    const { provider } = connected(32768);
    await provider.chat("hello", { thinking: false });
    expect(fs.readFileSync(file, "utf8")).toMatch(
      /^\d{4}-\d\d-\d\dT[\d:.]+Z \[SHIELD\] chat request, thinking off\n$/
    );
    vi.stubEnv("SHIELD_SERVER_LOG", "");
    await provider.chat("again");
    expect(fs.readFileSync(file, "utf8").split("\n")).toHaveLength(2);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("keeps each request's thinking and reply in SHIELD_THOUGHT_LOG, and nothing without it", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shield-log-"));
    const file = path.join(dir, "thoughts.jsonl");
    vi.stubEnv("SHIELD_THOUGHT_LOG", file);
    const provider = new LlamaServerProvider();
    Object.assign(provider, {
      process: { exitCode: null },
      baseUrl: "http://server",
      contextSize: 32768,
    });
    const events = [
      { choices: [{ delta: { reasoning_content: "They want a " } }] },
      { choices: [{ delta: { reasoning_content: "greeting." } }] },
      { choices: [{ delta: { content: "Hi!" } }] },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            [...events.map((e) => `data: ${JSON.stringify(e)}`), "data: [DONE]"]
              .map((line) => `${line}\n\n`)
              .join("")
          )
      )
    );
    provider.applySystemPrompt("You are SHIELD.");
    await provider.chat("hello");
    const lines = fs.readFileSync(file, "utf8").trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({
      session: "You are SHIELD.",
      message: "hello",
      thinking: "They want a greeting.",
      reply: "Hi!",
    });
    vi.stubEnv("SHIELD_THOUGHT_LOG", "");
    await provider.chat("again");
    expect(fs.readFileSync(file, "utf8").trim().split("\n")).toHaveLength(1);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("saves the request that stalled, to send it again to a fresh server", async () => {
    vi.useFakeTimers();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shield-log-"));
    const file = path.join(dir, "server.log");
    vi.stubEnv("SHIELD_SERVER_LOG", file);
    const provider = new LlamaServerProvider();
    Object.assign(provider, {
      process: { exitCode: null },
      baseUrl: "http://server",
      contextSize: 32768,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        if (url.endsWith("/slots")) return new Response("[]");
        const body = new ReadableStream({
          start(controller) {
            init.signal?.addEventListener("abort", () =>
              controller.error(new DOMException("aborted", "AbortError"))
            );
          },
        });
        return new Response(body);
      })
    );

    const outcome = provider.chat("fix calc.py").catch(() => "stalled");
    await vi.advanceTimersByTimeAsync(STALL_MS + 1000);
    expect(await outcome).toBe("stalled");
    vi.useRealTimers();

    const log = fs.readFileSync(file, "utf8");
    expect(log).toContain("no progress for 5 minutes");
    const saved = /the stalled request was saved to (\S+)/.exec(log)?.[1];
    const request = JSON.parse(fs.readFileSync(saved!, "utf8"));
    expect(request.messages.at(-1)).toEqual({
      role: "user",
      content: "fix calc.py",
    });
    expect(request.stream).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("reasoning effort", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("is sent with a reply that thinks, and kept by forked sessions", async () => {
    const { provider, sent } = connected(8000);
    Object.assign(provider, { reasoningEffort: "medium" });
    await provider.chat("plan the kit");
    expect((sent[0] as { reasoning_effort?: string }).reasoning_effort).toBe(
      "medium"
    );
    await provider.fork("You are the coder.").chat("go");
    expect((sent[1] as { reasoning_effort?: string }).reasoning_effort).toBe(
      "medium"
    );
  });

  it("is left out when thinking is off, or when the model has none", async () => {
    const { provider, sent } = connected(8000);
    Object.assign(provider, { reasoningEffort: "medium" });
    await provider.chat("hi", { thinking: false });
    expect(sent[0]).not.toHaveProperty("reasoning_effort");
    Object.assign(provider, { reasoningEffort: undefined });
    await provider.chat("hi");
    expect(sent[1]).not.toHaveProperty("reasoning_effort");
  });
});

describe("presence penalty", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("is sent with every request when the model sets one, forks included", async () => {
    const { provider, sent } = connected(8000);
    Object.assign(provider, { presencePenalty: 1.5 });
    await provider.chat("write the kit", { thinking: false });
    expect(sent[0]).toHaveProperty("presence_penalty", 1.5);
    await provider.fork("You are the coder.").chat("go");
    expect(sent[1]).toHaveProperty("presence_penalty", 1.5);
  });

  it("is left out for a model that sets none", async () => {
    const { provider, sent } = connected(8000);
    await provider.chat("hi");
    expect(sent[0]).not.toHaveProperty("presence_penalty");
  });
});
