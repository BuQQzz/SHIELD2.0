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

  it("makes room and sends once more when the provider says the prompt is too long", async () => {
    const sent = fakeProvider(zdrHeaders, "Fits now.");
    const real = globalThis.fetch as unknown as (
      url: string,
      init: RequestInit
    ) => Promise<Response>;
    let refused = 1;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        const body = JSON.parse(init.body as string) as { stream?: boolean };
        if (body.stream && refused-- > 0)
          return new Response(
            JSON.stringify({
              error: {
                message:
                  "This endpoint's maximum context length is 24000 tokens. However, you requested about 30000 tokens.",
              },
            }),
            { status: 400 }
          );
        return real(url, init);
      })
    );
    const provider = new LlamaServerProvider();
    await provider.attach(endpoint, "p");
    const history: { role: "user" | "assistant"; content: string }[] = [];
    for (let i = 0; i < 8; i++) {
      history.push(
        { role: "user", content: `step ${i} ` + "x".repeat(8000) },
        { role: "assistant", content: `did step ${i}` }
      );
    }
    provider.setChatHistory(
      history as Parameters<typeof provider.setChatHistory>[0]
    );
    expect(await provider.chat("next")).toBe("Fits now.");
    // The provider's own window from now on
    expect(provider.getContextSize()).toBe(24000);
    // The request that went through was smaller than the refused one
    const last = sent.filter((s) => s.body.stream).at(-1)!;
    expect(JSON.stringify(last.body.messages).length).toBeLessThan(64000);
    // Refused again after making room: said plainly
    refused = 2;
    await expect(provider.chat("again")).rejects.toThrow(
      /too long for deepseek-v4, even after making room/
    );
  });

  it("does not try again a request the provider refused as wrong", async () => {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls++;
        return new Response("{}", { status: 400 });
      })
    );
    const provider = new LlamaServerProvider();
    await provider.attach(endpoint, "p");
    await expect(provider.chat("hi")).rejects.toThrow(/HTTP 400/);
    expect(calls).toBe(1);
  });

  it("stops waiting to try again when the user presses Stop", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("{}", { status: 503, headers: { "retry-after": "60" } })
      )
    );
    const provider = new LlamaServerProvider();
    await provider.attach(endpoint, "p");
    const stop = new AbortController();
    const reply = provider.chat("hi", {
      signal: stop.signal,
      onProgress: (p) => {
        if (p.phase === "waiting" && p.retry) stop.abort();
      },
    });
    await expect(reply).resolves.toBe("");
  });

  it("sends a title request the same way, and drops it if not confirmed", async () => {
    const sent = fakeProvider(zdrHeaders, "ok", "Weather in Paris");
    const provider = new LlamaServerProvider();
    await provider.attach(endpoint, "p");
    await expect(provider.generateTitle("what is the weather")).resolves.toBe(
      "Weather in Paris"
    );
    expect(sent[0]?.headers.Authorization).toBe("Bearer xpl_secret0123456789");
    expect(sent[0]?.body.provider).toEqual({ zdr: true });

    fakeProvider({}, "ok", "Weather in Paris");
    await expect(
      provider.generateTitle("what is the weather")
    ).rejects.toBeInstanceOf(ZdrNotConfirmedError);
  });

  it("puts who served the reply in the stats, and times the whole reply", async () => {
    fakeProvider(zdrHeaders);
    const provider = new LlamaServerProvider();
    await provider.attach(endpoint, "p");
    await provider.chat("hi");
    const stats = provider.getLastStats();
    expect(stats?.servedBy).toEqual({ provider: "bedrock", zdr: true });
    expect(stats?.outputTokens).toBe(6);
    expect(stats?.tokensPerSecond).toBeGreaterThan(0);
  });

  it("leaves a local server's stats without a provider", async () => {
    fakeProvider({});
    const provider = new LlamaServerProvider();
    Object.assign(provider, {
      process: { exitCode: null },
      baseUrl: "http://127.0.0.1:9999",
      contextSize: 8192,
    });
    await provider.chat("hi");
    expect(provider.getLastStats()).not.toHaveProperty("servedBy");
  });

  it("gives a thinking model room for its thought when it writes a title", async () => {
    const sent = fakeProvider(zdrHeaders, "ok", "Weather in Paris");
    const provider = new LlamaServerProvider();
    await provider.attach(endpoint, "p");
    await provider.generateTitle("what is the weather");
    expect(sent[0]?.body.max_tokens).toBe(400);
  });

  it("titles the chat from the message when the model returned no title", async () => {
    fakeProvider(zdrHeaders, "ok", "");
    const provider = new LlamaServerProvider();
    await provider.attach(endpoint, "p");
    await expect(
      provider.generateTitle("how do I fix this bug in my code today please")
    ).resolves.toBe("how do I fix this bug...");
  });

  it("lets a sub-agent chat on the same provider, with its own history", async () => {
    const sent = fakeProvider(zdrHeaders);
    const provider = new LlamaServerProvider();
    await provider.attach(endpoint, "orchestrator");

    const agent = provider.fork("coder", { keepWholeHistory: true });
    await agent.chat("write it");
    expect(sent[0]?.headers.Authorization).toBe("Bearer xpl_secret0123456789");
    expect(sent[0]?.body.messages[0]).toEqual({
      role: "system",
      content: "coder",
    });
    expect(sent[0]?.body.provider).toEqual({ zdr: true });
  });

  it("puts an agent's cost on the main session's next reply", async () => {
    const sent = fakeProvider(zdrHeaders);
    const provider = new LlamaServerProvider();
    await provider.attach(
      { ...endpoint, pricing: { input: 1, output: 1 } },
      "orchestrator"
    );
    const agent = provider.fork("coder", { keepWholeHistory: true });
    await agent.chat("write it");
    // 120 + 6 tokens at $1 per million each
    expect(agent.getLastStats()?.cost).toBeUndefined();
    await provider.chat("go on");
    expect(provider.getLastStats()?.cost).toBeCloseTo(2 * 126e-6, 12);
    expect(sent).toHaveLength(2);
  });

  it("sends the user's thinking level, and goes on without it when refused", async () => {
    const sent: Sent["body"][] = [];
    let refuse = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const body = JSON.parse(init.body as string) as Sent["body"];
        sent.push(body);
        if (refuse) {
          refuse = false;
          return new Response('{"error":"reasoning effort not supported"}', {
            status: 400,
          });
        }
        return new Response(
          `data: ${JSON.stringify({ choices: [{ delta: { content: "ok" } }] })}\n\ndata: [DONE]\n\n`,
          { headers: zdrHeaders }
        );
      })
    );
    const provider = new LlamaServerProvider();
    await provider.attach({ ...endpoint }, "You are SHIELD.");
    provider.setThinkingLevel("max");
    expect(await provider.chat("hi")).toBe("ok");
    expect(sent[0]?.reasoning).toEqual({ effort: "max" });
    expect(sent[1]).not.toHaveProperty("reasoning");
  });

  it("sizes the context from estimates, asking the provider for no tokenizer", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("no request expected");
      })
    );
    const provider = new LlamaServerProvider();
    await provider.attach(endpoint, "You are SHIELD.");
    provider.setChatHistory([
      { role: "user", content: "x".repeat(300) },
      { role: "assistant", content: "y".repeat(300) },
    ]);
    const breakdown = await provider.getContextBreakdown();
    expect(breakdown?.size).toBe(32768);
    expect(breakdown?.used).toBeGreaterThan(150);
  });
});
