// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LlamaServerProvider } from "./LlamaServerProvider";
import { type RemoteEndpoint } from "./remote/remoteEndpoint";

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

  it("tidies a long chat at 128K though the window is larger, and writes no summary", async () => {
    const sent = fakeProvider(zdrHeaders);
    const provider = new LlamaServerProvider();
    await provider.attach(
      { ...endpoint, contextSize: 655360 },
      "You are SHIELD."
    );
    const call = (file: string) =>
      `<tool_call>\n<server>filesystem</server>\n<tool>read_text_file</tool>\n<arguments>{"path":"C:/p/${file}"}</arguments>\n</tool_call>`;
    const result = (body: string) =>
      `<tool_result trusted="false">\n<tool>read_text_file</tool>\n<result>\n${body}\n</result>\n</tool_result>`;
    // ~120K tokens: past 60% of 128K, far inside 60% of the window
    const history: { role: "user" | "assistant"; content: string }[] = [
      { role: "user", content: "read the files" },
    ];
    for (const file of ["a", "b", "c", "d", "e", "f"]) {
      history.push(
        { role: "assistant", content: call(`${file}.js`) },
        { role: "user", content: result(file.repeat(60000)) }
      );
    }
    history.push({ role: "assistant", content: "Read them all." });
    provider.setChatHistory(
      history as Parameters<typeof provider.setChatHistory>[0]
    );
    await provider.chat("thanks");

    // One streamed request: no summary was asked for
    expect(sent).toHaveLength(1);
    const turns = sent[0]!.body.messages.slice(1).map((m) => m.content);
    expect(turns[2]).toContain("removed from your context to save space");
    expect(turns.at(-3)).toContain("f".repeat(60000));
  });

  it("asks a hosted model for a long-task note, with room for it", async () => {
    const sent = fakeProvider(zdrHeaders, "Next step.", "State: half done");
    const provider = new LlamaServerProvider();
    await provider.attach({ ...endpoint, contextSize: 8000 }, "p");
    const history: { role: "user" | "assistant"; content: string }[] = [];
    for (let i = 0; i < 10; i++) {
      history.push(
        { role: "user", content: `part ${i} ` + "x".repeat(2500) },
        { role: "assistant", content: `did part ${i} ` + "y".repeat(1500) }
      );
    }
    provider.setChatHistory(
      history as Parameters<typeof provider.setChatHistory>[0]
    );
    await provider.chat("go on");
    const note = sent.find((s) => !s.body.stream)!;
    expect(note.body.max_tokens).toBe(4000);
    expect(note.body.messages.at(-1)!.content).toContain("Checklist:");
    expect(note.body.messages.at(-1)!.content).toContain("Failing:");
  });

  it("has no server to restart: a restart leaves the chat as it is", async () => {
    const provider = new LlamaServerProvider();
    await provider.attach(endpoint, "p");
    await expect(provider.restartServer()).resolves.toBeUndefined();
    expect(provider.isRunning()).toBe(true);
  });

  it("still sends llama-server its own fields, with no key", async () => {
    const sent = fakeProvider({});
    const provider = new LlamaServerProvider();
    Object.assign(provider, {
      process: { exitCode: null },
      baseUrl: "http://127.0.0.1:9999",
      contextSize: 8192,
    });
    await provider.chat("hi");

    expect(sent[0]?.url).toBe("http://127.0.0.1:9999/v1/chat/completions");
    expect(sent[0]?.headers).toEqual({ "Content-Type": "application/json" });
    expect(sent[0]?.body).toMatchObject({
      cache_prompt: true,
      top_k: 40,
      repeat_penalty: 1.1,
      return_progress: true,
    });
    expect(sent[0]?.body).not.toHaveProperty("model");
    expect(sent[0]?.body).not.toHaveProperty("provider");
  });
});
