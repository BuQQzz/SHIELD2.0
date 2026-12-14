// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { LlamaServerProvider } from "./LlamaServerProvider";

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

describe("native tool calls", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("sends the tools and turns streamed calls into SHIELD's text form", async () => {
    const provider = new LlamaServerProvider();
    Object.assign(provider, {
      process: { exitCode: null },
      baseUrl: "http://server",
      contextSize: 8000,
    });
    provider.applySystemPrompt("You are SHIELD.", [
      {
        name: "web_search",
        description: "Search",
        serverName: "web",
        inputSchema: { type: "object" },
      },
    ]);
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(init.body as string));
        const events = [
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      function: { name: "web_search", arguments: '{"query":' },
                    },
                  ],
                },
              },
            ],
          },
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, function: { arguments: '"radio"}' } },
                  ],
                },
              },
            ],
          },
          { choices: [], usage: { prompt_tokens: 50, completion_tokens: 9 } },
        ];
        return new Response(
          [...events.map((e) => `data: ${JSON.stringify(e)}`), "data: [DONE]"]
            .map((l) => `${l}\n\n`)
            .join("")
        );
      })
    );
    const streamed: string[] = [];
    const reply = await provider.chat("find radio prices", {
      onToken: (t) => streamed.push(t),
    });

    expect(bodies[0]!.tools).toEqual([
      {
        type: "function",
        function: {
          name: "web_search",
          description: "Search",
          parameters: { type: "object" },
        },
      },
    ]);
    const text =
      typeof reply === "string"
        ? reply
        : (reply as { response: string }).response;
    expect(streamed.join("")).toBe(text);
    expect(text).toBe(
      '<tool_call>\n<server>web</server>\n<tool>web_search</tool>\n<arguments>{"query":"radio"}</arguments>\n</tool_call>\n'
    );
  });

  it("sends a message whose reply came back empty once more, without thinking", async () => {
    const { provider, sent } = connected(8000);
    const replies = ["", "Done."];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        sent.push(JSON.parse(init.body as string));
        const content = replies.shift() ?? "";
        const events = content ? [{ choices: [{ delta: { content } }] }] : [];
        return new Response(
          [...events.map((e) => `data: ${JSON.stringify(e)}`), "data: [DONE]"]
            .map((l) => `${l}\n\n`)
            .join("")
        );
      })
    );
    const reply = await provider.chat("add the section");
    const text =
      typeof reply === "string"
        ? reply
        : (reply as { response: string }).response;
    expect(text).toBe("Done.");
    expect(sent).toHaveLength(2);
    expect(sent[1]).toHaveProperty(
      "chat_template_kwargs.enable_thinking",
      false
    );
  });

  it("ends a reply that writes a made-up result as text, and keeps what came before", async () => {
    const provider = new LlamaServerProvider();
    Object.assign(provider, {
      process: { exitCode: null },
      baseUrl: "http://server",
      contextSize: 8000,
    });
    provider.applySystemPrompt("You are SHIELD.", [
      {
        name: "read_text_file",
        description: "Read",
        inputSchema: { type: "object" },
      },
    ]);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        const events = [
          "I read the file. ",
          "You executed 1 tool call(s). Here",
          " are the results: # made up",
        ].map((content) => ({ choices: [{ delta: { content } }] }));
        return new Response(
          [...events.map((e) => `data: ${JSON.stringify(e)}`), "data: [DONE]"]
            .map((l) => `${l}\n\n`)
            .join("")
        );
      })
    );
    const reply = await provider.chat("read a.md");
    const text =
      typeof reply === "string"
        ? reply
        : (reply as { response: string }).response;
    expect(text).toBe("I read the file.");
  });

  it("ends a reply whose call ran on into a result it wrote, and keeps the repaired call", async () => {
    const provider = new LlamaServerProvider();
    Object.assign(provider, {
      process: { exitCode: null },
      baseUrl: "http://server",
      contextSize: 8000,
    });
    provider.applySystemPrompt("You are SHIELD.", [
      {
        name: "read_text_file",
        description: "Read",
        inputSchema: { type: "object" },
      },
    ]);
    const bodies: Record<string, unknown>[] = [];
    const piece = (args: string, name?: string) => ({
      choices: [
        {
          delta: {
            tool_calls: [{ index: 0, function: { name, arguments: args } }],
          },
        },
      ],
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(init.body as string));
        const events = [
          piece(
            '{"path":"/p/a.md</parameter>\\n</function>\\n</tool_call>\\n',
            "read_text_file"
          ),
          piece("You executed 1 tool call(s). Here are the results:\\n"),
          piece("# A file it made up"),
        ];
        return new Response(
          [...events.map((e) => `data: ${JSON.stringify(e)}`), "data: [DONE]"]
            .map((l) => `${l}\n\n`)
            .join("")
        );
      })
    );
    const reply = await provider.chat("read a.md");
    const text =
      typeof reply === "string"
        ? reply
        : (reply as { response: string }).response;
    expect(text).not.toContain("made up");

    await provider.chat("go on");
    const messages = bodies[1]!.messages as { role: string; content: string }[];
    expect(messages[2]!.content).toBe(
      '<tool_call>\n<server>filesystem</server>\n<tool>read_text_file</tool>\n<arguments>{"path":"/p/a.md"}</arguments>\n</tool_call>\n'
    );
  });

  it("sends no tools when none are set, and none from a forked session", async () => {
    const { provider, sent } = connected(8000);
    await provider.chat("hi");
    expect(sent[0]).not.toHaveProperty("tools");
    provider.applySystemPrompt("x", [
      { name: "web_search", description: "Search" },
    ]);
    await provider.fork("You are the coder.").chat("go");
    expect(sent[1]).not.toHaveProperty("tools");
  });
});
