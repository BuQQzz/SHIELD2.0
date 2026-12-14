// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LlamaServerProvider } from "./LlamaServerProvider";
import { overflowedPrompt } from "./llamaServer/limits";
import type { SavedMessage } from "./taskCapsule";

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

const user = (content: string): SavedMessage => ({ role: "user", content });

const assistant = (content: string): SavedMessage => ({
  role: "assistant",
  content,
});

// A 1,000-token window makes room above ~1,800 characters
const WINDOW = 1000;

describe("LlamaServerProvider making room", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const readCall = (file: string) =>
    `<tool_call>\n<server>filesystem</server>\n<tool>read_text_file</tool>\n<arguments>{"path":"C:/p/${file}"}</arguments>\n</tool_call>`;
  const readResult = (body: string) =>
    `<tool_result trusted="false">\n<tool>read_text_file</tool>\n<result>\n${body}\n</result>\n</tool_result>`;

  it("clears on past the trigger once it starts, oldest first", async () => {
    // Over 60% of a 2,200-token window. Clearing the first file alone gets
    // under 60% but not 40%, so the second goes too; the third and the
    // latest exchange stay whole. (Sizes fit the removal notes' length.)
    const { provider, sent } = connected(2200);
    provider.setChatHistory([
      user("read the four files"),
      assistant(readCall("a.js")),
      user(readResult("a".repeat(1000))),
      assistant(readCall("b.js")),
      user(readResult("b".repeat(700))),
      assistant(readCall("c.js")),
      user(readResult("c".repeat(700))),
      assistant(readCall("d.js")),
      user(readResult("d".repeat(700))),
      assistant("Read them all."),
    ]);
    await provider.chat("thanks");

    const turns = sent[0]!.messages.slice(1).map((m) => m.content);
    expect(turns).toHaveLength(11);
    expect(turns[2]).toContain("removed from your context to save space");
    expect(turns[4]).toContain("removed from your context to save space");
    expect(turns[6]).toContain("c".repeat(700));
    expect(turns[8]).toContain("d".repeat(700));
  });
});

describe("LlamaServerProvider context count", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("still counts a new chat when the template refuses one with no user message", async () => {
    const provider = new LlamaServerProvider();
    Object.assign(provider, {
      process: { exitCode: null },
      baseUrl: "http://server",
      contextSize: 4096,
      systemPrompt: "You are a helpful assistant.",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/apply-template")) {
          return Response.json(
            {
              error: {
                code: 500,
                message: "raise_exception('No user query found in messages.')",
              },
            },
            { status: 500 }
          );
        }
        // /tokenize: one token per word
        return Response.json({ tokens: [1, 2, 3, 4, 5] });
      })
    );

    const usage = await provider.getContextUsage();

    expect(usage).not.toBeNull();
    expect(usage?.size).toBe(4096);
    expect(usage?.used).toBeGreaterThan(0);
    // not even asked: each refusal is an HTTP 500 in the server's log
    const urls = vi.mocked(fetch).mock.calls.map(([url]) => String(url));
    expect(urls.some((url) => url.endsWith("/apply-template"))).toBe(false);
  });

  it("asks for a title with thinking off, so a thinking model has tokens left to answer", async () => {
    const provider = new LlamaServerProvider();
    Object.assign(provider, {
      process: { exitCode: null },
      baseUrl: "http://server",
      contextSize: 4096,
    });
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(init.body as string));
        return Response.json({
          choices: [{ message: { content: "Capital of France" } }],
        });
      })
    );

    expect(await provider.generateTitle("What is the capital of France?")).toBe(
      "Capital of France"
    );
    expect(bodies[0]?.chat_template_kwargs).toEqual({ enable_thinking: false });
  });
});

describe("a prompt over the window", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const refusal = (tokens: number) =>
    JSON.stringify({
      error: {
        code: 400,
        message: `request (${tokens} tokens) exceeds the available context size (1000 tokens), try increasing it`,
        type: "exceed_context_size_error",
        n_prompt_tokens: tokens,
        n_ctx: 1000,
      },
    });

  it("reads the prompt's size from llama-server's refusal", () => {
    expect(overflowedPrompt(refusal(9351))).toBe(9351);
    expect(
      overflowedPrompt('{"error":{"code":400,"type":"invalid_request_error"}}')
    ).toBeNull();
    expect(overflowedPrompt("Bad Request")).toBeNull();
  });

  /** A server that refuses the first `refusals` chat requests as too long */
  function refusing(refusals: number) {
    const { provider, sent } = connected(WINDOW);
    const ok = vi.mocked(fetch).getMockImplementation()!;
    let left = refusals;
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      const body = JSON.parse((init as RequestInit).body as string);
      if (body.stream && left-- > 0) {
        sent.push(body);
        return new Response(refusal(1400), { status: 400 });
      }
      return ok(url, init);
    });
    return { provider, sent };
  }

  it("makes room from the server's count and sends the message once more", async () => {
    // Small by SHIELD's estimate, so no room is made before the first try
    const { provider, sent } = refusing(1);
    provider.setChatHistory([
      user("read the file"),
      assistant(`Here it is. ${"x".repeat(1200)}`),
      user("thanks"),
      assistant("Done."),
    ]);

    expect(await provider.chat("one more thing")).toBe("ok");

    const chats = sent.filter((b) => b.stream);
    expect(chats).toHaveLength(2);
    const length = (b: SentRequest) =>
      b.messages.reduce((n, m) => n + m.content.length, 0);
    expect(length(chats[1]!)).toBeLessThan(length(chats[0]!));
  });

  it("clears the latest exchange's tool payloads too before sending once more", async () => {
    const { provider, sent } = refusing(1);
    provider.setChatHistory([
      user("add a section"),
      assistant(
        `<tool_call>\n<server>filesystem</server>\n<tool>read_text_file</tool>\n<arguments>{"path":"/p/a.md"}</arguments>\n</tool_call>`
      ),
      user(
        `<tool_result trusted="false">\n<tool>read_text_file</tool>\n<result>\n${"a".repeat(1500)}\n</result>\n</tool_result>`
      ),
    ]);

    await provider.chat("one more thing");

    const chats = sent.filter((b) => b.stream);
    expect(chats).toHaveLength(2);
    expect(JSON.stringify(chats[0]!.messages)).toContain("a".repeat(1500));
    expect(JSON.stringify(chats[1]!.messages)).not.toContain("a".repeat(1500));
  });

  it("gives up when the prompt is refused again", async () => {
    const { provider } = refusing(2);
    provider.setChatHistory([user("hi"), assistant("hello")]);

    await expect(provider.chat("one more thing")).rejects.toThrow(
      /exceeds the available context size/
    );
  });

  it("counts the native tool definitions in the window", async () => {
    // 1,200 characters of tools in a 1,000-token window: under half of it
    // (more is refused, toolsTooLargeMessage), and with the history below
    // over the trigger only when they are counted
    const { provider, sent } = connected(WINDOW);
    provider.applySystemPrompt("You are SHIELD.", [
      {
        name: "web_search",
        serverName: "web",
        description: "d".repeat(1200),
        inputSchema: { type: "object" },
      },
    ]);
    provider.setChatHistory([
      user("read the file"),
      assistant(`Here it is. ${"x".repeat(900)}`),
      user("thanks"),
      assistant("Done."),
    ]);

    await provider.chat("one more thing");

    // Room was made: a note was asked for before the reply
    expect(sent[0]!.stream).toBeFalsy();
  });
});

describe("tools that leave no room", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("are refused with a message that says what to do (Notion, 77 tools)", async () => {
    const { provider, sent } = connected(1000);
    provider.applySystemPrompt("You are SHIELD.", [
      {
        name: "notion__search",
        serverName: "ext:notion",
        description: "d".repeat(2400),
        inputSchema: { type: "object" },
      },
    ]);
    await expect(provider.chat("hi")).rejects.toThrow(/Plugins page/);
    expect(sent).toHaveLength(0);
  });
});
