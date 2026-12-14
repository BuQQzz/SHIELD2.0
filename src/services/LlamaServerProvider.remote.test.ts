// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LlamaServerProvider } from "./LlamaServerProvider";
import {
  ZdrNotConfirmedError,
  type RemoteEndpoint,
} from "./remote/remoteEndpoint";

const endpoint: RemoteEndpoint = {
  providerId: "exp-1",
  providerName: "Experiential Labs",
  baseUrl: "https://api.experientiallabs.ai/v1",
  apiKey: "xpl_secret0123456789",
  model: "deepseek-v4",
  contextSize: 32768,
  requireZdr: true,
};

interface Sent {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown> & {
    messages: { role: string; content: string }[];
  };
}

/** A fake provider: streamed requests get `reply`, others get `note` */
function fakeProvider(
  responseHeaders: Record<string, string> | (() => Record<string, string>),
  reply = "Hello from the cloud.",
  note = "a note"
) {
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as Sent["body"];
      sent.push({ url, headers: init.headers as Record<string, string>, body });
      const headers =
        typeof responseHeaders === "function"
          ? responseHeaders()
          : responseHeaders;
      if (!body.stream) {
        return Response.json(
          { choices: [{ message: { content: note } }] },
          { headers }
        );
      }
      const events = [
        { choices: [{ delta: { content: reply } }] },
        { choices: [], usage: { prompt_tokens: 120, completion_tokens: 6 } },
      ];
      return new Response(
        [...events.map((e) => `data: ${JSON.stringify(e)}`), "data: [DONE]"]
          .map((line) => `${line}\n\n`)
          .join(""),
        { headers }
      );
    })
  );
  return sent;
}

const zdrHeaders = {
  "x-gateway-zdr": "true",
  "x-gateway-provider": "bedrock",
};

describe("LlamaServerProvider on a hosted model", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("is running once attached, with no process, until it is stopped", async () => {
    const provider = new LlamaServerProvider();
    expect(provider.isRunning()).toBe(false);
    await provider.attach(endpoint, "You are SHIELD.");
    expect(provider.isRunning()).toBe(true);
    expect(provider.getContextSize()).toBe(32768);
    await provider.stop();
    expect(provider.isRunning()).toBe(false);
  });

  it("sends a standard request with the key and the zero-retention demand", async () => {
    const sent = fakeProvider(zdrHeaders);
    const provider = new LlamaServerProvider();
    await provider.attach(endpoint, "You are SHIELD.");

    const reply = await provider.chat("hi", {
      temperature: 0.2,
      maxTokens: 100,
    });
    expect(reply).toBe("Hello from the cloud.");

    expect(sent).toHaveLength(1);
    const [request] = sent;
    expect(request?.url).toBe(
      "https://api.experientiallabs.ai/v1/chat/completions"
    );
    expect(request?.headers.Authorization).toBe("Bearer xpl_secret0123456789");
    expect(request?.body).toMatchObject({
      model: "deepseek-v4",
      stream: true,
      temperature: 0.2,
      // Raised to the hosted floor: its thinking counts against it
      max_tokens: 32768,
      provider: { zdr: true },
    });
    expect(request?.body.messages).toEqual([
      { role: "system", content: "You are SHIELD." },
      { role: "user", content: "hi" },
    ]);
    for (const field of [
      "cache_prompt",
      "top_k",
      "repeat_penalty",
      "return_progress",
      "timings_per_token",
      "chat_template_kwargs",
    ]) {
      expect(request?.body).not.toHaveProperty(field);
    }
  });

  it("keeps the chat, reports the provider's token counts and how it was served", async () => {
    const sent = fakeProvider(zdrHeaders);
    const provider = new LlamaServerProvider();
    await provider.attach(endpoint, "You are SHIELD.");

    await provider.chat("first");
    await provider.chat("second");
    expect(sent[1]?.body.messages.map((m) => m.content)).toEqual([
      "You are SHIELD.",
      "first",
      "Hello from the cloud.",
      "second",
    ]);

    expect(provider.getLastServedBy()).toMatchObject({
      provider: "bedrock",
      zdr: true,
    });
    expect(provider.getMeasuredContext()).toEqual({ used: 126, size: 32768 });
    expect(provider.getLastStats()?.outputTokens).toBe(6);
  });

  it("throws the reply away when zero retention is required and not confirmed", async () => {
    const sent = fakeProvider({ "x-gateway-zdr": "false" });
    const provider = new LlamaServerProvider();
    await provider.attach(endpoint, "You are SHIELD.");

    await expect(provider.chat("secret plans")).rejects.toBeInstanceOf(
      ZdrNotConfirmedError
    );

    // Nothing of the exchange is in the chat: the next request has none of it
    const again = fakeProvider(zdrHeaders);
    await provider.chat("another");
    expect(again[0]?.body.messages.map((m) => m.content)).toEqual([
      "You are SHIELD.",
      "another",
    ]);
    expect(sent).toHaveLength(1);
  });

  it("is not held to it when zero retention is not required", async () => {
    fakeProvider({});
    const provider = new LlamaServerProvider();
    await provider.attach({ ...endpoint, requireZdr: false }, "p");
    await expect(provider.chat("hi")).resolves.toBe("Hello from the cloud.");
    expect(provider.getLastServedBy()?.zdr).toBeUndefined();
  });

  it("names the provider and keeps the key out of an HTTP error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: { message: "bad key" } }), {
            status: 401,
          })
      )
    );
    const provider = new LlamaServerProvider();
    await provider.attach(endpoint, "p");
    const error = await provider.chat("hi").catch((e: Error) => e);
    expect((error as Error).message).toContain(
      "Experiential Labs rejected the key"
    );
    expect((error as Error).message).not.toContain("xpl_");
  });

  it("tries again after a rate limit, saying so, and keeps the chat as one turn", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0); // shortest waits
    let calls = 0;
    const ok = fakeProvider(zdrHeaders, "Done after the wait.");
    const real = globalThis.fetch as unknown as (
      url: string,
      init: RequestInit
    ) => Promise<Response>;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calls++;
        if (calls === 1)
          return new Response(JSON.stringify({ error: "slow down" }), {
            status: 429,
            headers: { "retry-after": "0" },
          });
        if (calls === 2) {
          throw Object.assign(new TypeError("fetch failed"), {
            cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }),
          });
        }
        return real(url, init);
      })
    );
    const provider = new LlamaServerProvider();
    await provider.attach(endpoint, "p");
    const progress: unknown[] = [];
    const reply = await provider.chat("hi", {
      onProgress: (p) => progress.push(p),
    });
    expect(reply).toBe("Done after the wait.");
    expect(calls).toBe(3);
    expect(ok).toHaveLength(1);
    expect(progress).toContainEqual(
      expect.objectContaining({
        phase: "waiting",
        retry: { attempt: 1, reason: "Rate limited" },
      })
    );
    expect(progress).toContainEqual(
      expect.objectContaining({
        retry: { attempt: 2, reason: "Connection dropped" },
      })
    );
    // One user message and one reply: the failed tries left nothing behind
    const history = (provider as unknown as { history: unknown[] }).history;
    expect(history).toHaveLength(2);
  }, 15_000);

  it("asks once more at low effort when thinking used the whole reply, then says so", async () => {
    const bodies: Record<string, unknown>[] = [];
    let thoughtOut = 2;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const body = JSON.parse(init.body as string) as Record<string, unknown>;
        bodies.push(body);
        const events =
          thoughtOut-- > 0
            ? [
                {
                  choices: [
                    { delta: { reasoning_content: "hmm ".repeat(50) } },
                  ],
                },
                { choices: [{ delta: {}, finish_reason: "length" }] },
              ]
            : [{ choices: [{ delta: { content: "Writing models.py." } }] }];
        return new Response(
          [...events.map((e) => `data: ${JSON.stringify(e)}`), "data: [DONE]"]
            .map((line) => `${line}\n\n`)
            .join(""),
          { headers: zdrHeaders }
        );
      })
    );
    const provider = new LlamaServerProvider();
    await provider.attach(endpoint, "p");
    // Thought out once: sent again at low effort with the note, and answered
    thoughtOut = 1;
    expect(await provider.chat("build it")).toBe("Writing models.py.");
    expect(bodies).toHaveLength(2);
    expect(bodies[1]!.reasoning).toEqual({ effort: "low" });
    const last = (bodies[1]!.messages as { content: string }[]).at(-1)!;
    expect(last.content).toContain("whole reply limit");
    // Remembered for this model on Default: the next request thinks low
    expect(bodies[2]).toBeUndefined();
    thoughtOut = 0;
    await provider.chat("go on");
    expect(bodies[2]!.reasoning).toEqual({ effort: "low" });
    // Thought out both times: said plainly, not an empty turn
    thoughtOut = 2;
    await expect(provider.chat("next")).rejects.toThrow(
      /whole reply on thinking, twice/
    );
  });
});
