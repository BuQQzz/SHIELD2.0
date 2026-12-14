// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { LlamaServerProvider } from "./LlamaServerProvider";
import { STALL_MS } from "./llamaServer/limits";

describe("LlamaServerProvider a server that goes silent", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("restarts the server after STALL_MS with no bytes, then gives up if it stalls again", async () => {
    vi.useFakeTimers();
    const provider = new LlamaServerProvider();
    Object.assign(provider, {
      process: { exitCode: null },
      baseUrl: "http://server",
      contextSize: 32768,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        // Headers arrive, then the body never says anything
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

    const restart = vi
      .spyOn(provider, "restartServer")
      .mockResolvedValue(undefined);

    const outcome = provider.chat("hello").then(
      () => "returned",
      (error: Error) => error.message
    );
    await vi.advanceTimersByTimeAsync(STALL_MS + 1000);
    expect(restart).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(STALL_MS + 1000);
    expect(await outcome).toContain(
      "made no progress for 5 minutes, also after a restart"
    );
    expect(restart).toHaveBeenCalledTimes(1);
  });

  // The second hang (2026-10-21): the server's main thread spun at 100% and
  // sent a few bytes now and then, which kept a byte-based timer from firing
  it("still gives up when the server keeps sending bytes but no progress", async () => {
    vi.useFakeTimers();
    const provider = new LlamaServerProvider();
    Object.assign(provider, {
      process: { exitCode: null },
      baseUrl: "http://server",
      contextSize: 32768,
    });
    const tokens = (n: number) =>
      `data: ${JSON.stringify({ choices: [{ delta: {} }], timings: { predicted_n: n } })}\n\n`;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const encoder = new TextEncoder();
        let ping: ReturnType<typeof setInterval>;
        const body = new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(tokens(151)));
            // A repeat of the last count, and a comment line: no progress
            ping = setInterval(() => {
              controller.enqueue(
                encoder.encode(`: keep-alive\n\n${tokens(151)}`)
              );
            }, 60_000);
            init.signal?.addEventListener("abort", () => {
              clearInterval(ping);
              controller.error(new DOMException("aborted", "AbortError"));
            });
          },
        });
        return new Response(body);
      })
    );

    vi.spyOn(provider, "restartServer").mockResolvedValue(undefined);

    const outcome = provider.chat("hello").then(
      () => "returned",
      (error: Error) => error.message
    );
    await vi.advanceTimersByTimeAsync(2 * (STALL_MS + 61_000));
    expect(await outcome).toContain("made no progress for 5 minutes");
  });
});

// Live (2026-10-26): the prompt read set the one progress mark to 7,161,
// a thinking reply's count stayed under it, and a server writing 22 tok/s
// was given up on 5 minutes after the read
describe("LlamaServerProvider a long thinking reply after a long prompt", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("counts every new token as progress, though fewer than the prompt", async () => {
    vi.useFakeTimers();
    const provider = new LlamaServerProvider();
    Object.assign(provider, {
      process: { exitCode: null },
      baseUrl: "http://server",
      contextSize: 32768,
    });
    const event = (body: object) => `data: ${JSON.stringify(body)}\n\n`;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const encoder = new TextEncoder();
        let tick: ReturnType<typeof setInterval>;
        let n = 0;
        const body = new ReadableStream({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                event({
                  prompt_progress: {
                    processed: 7161,
                    total: 7161,
                    cache: 3756,
                  },
                })
              )
            );
            // A token a minute, timings only (thinking is not content):
            // 7 minutes, past STALL_MS, and still under 7,161
            tick = setInterval(() => {
              n += 1;
              if (n > 7) {
                clearInterval(tick);
                controller.enqueue(
                  encoder.encode(
                    event({ choices: [{ delta: { content: "Done." } }] })
                  )
                );
                controller.close();
                return;
              }
              controller.enqueue(
                encoder.encode(
                  event({
                    choices: [{ delta: {} }],
                    timings: { predicted_n: n * 400 },
                  })
                )
              );
            }, 60_000);
            init.signal?.addEventListener("abort", () => {
              clearInterval(tick);
              controller.error(new DOMException("aborted", "AbortError"));
            });
          },
        });
        return new Response(body);
      })
    );

    const outcome = provider.chat("hello").then(
      (reply) => reply,
      (error: Error) => error.message
    );
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(await outcome).toContain("Done.");
  });
});

describe("LlamaServerProvider thinking in circles", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("drops a reply whose thinking repeats itself and sends it again without thinking", async () => {
    const provider = new LlamaServerProvider();
    Object.assign(provider, {
      process: { exitCode: null },
      baseUrl: "http://server",
      contextSize: 32768,
    });
    const loop =
      "Wait, the file is calc.py, not calcul.py. Let me read calc.py again. Actually I listed it already. ";
    const sent: { chat_template_kwargs?: { enable_thinking?: boolean } }[] = [];
    let aborted = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const body = JSON.parse(init.body as string);
        sent.push(body);
        const encoder = new TextEncoder();
        const event = (delta: object) =>
          encoder.encode(
            `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`
          );
        if (body.chat_template_kwargs?.enable_thinking === false) {
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(event({ content: "Reading calc.py." }));
                controller.close();
              },
            })
          );
        }
        // Thinks the same passage over and over, and would never stop
        let timer: ReturnType<typeof setInterval>;
        return new Response(
          new ReadableStream({
            start(controller) {
              timer = setInterval(
                () => controller.enqueue(event({ reasoning_content: loop })),
                1
              );
              init.signal?.addEventListener("abort", () => {
                aborted = true;
                clearInterval(timer);
                controller.error(new DOMException("aborted", "AbortError"));
              });
            },
          })
        );
      })
    );

    expect(await provider.chat("next step?")).toBe("Reading calc.py.");
    expect(aborted).toBe(true);
    expect(sent).toHaveLength(2);
    expect(sent[0]!.chat_template_kwargs).toBeUndefined();
    expect(sent[1]!.chat_template_kwargs).toEqual({ enable_thinking: false });
    // the history holds the message once, with the answer that was kept
    expect(
      (provider as unknown as { history: { content: string }[] }).history.map(
        (m) => m.content
      )
    ).toEqual(["next step?", "Reading calc.py."]);
  });
});
