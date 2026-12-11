// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LlamaServerProvider } from "./LlamaServerProvider";
import type { RemoteEndpoint } from "./remote/remoteEndpoint";
import type { ToolDefinition } from "../types/prompts";

const endpoint: RemoteEndpoint = {
  providerId: "exp-1",
  providerName: "Experiential Labs",
  baseUrl: "https://api.experientiallabs.ai/v1",
  apiKey: "xpl_secret0123456789",
  model: "deepseek-v4",
  contextSize: 32768,
  requireZdr: false,
  tools: true,
};

const tools: ToolDefinition[] = [
  {
    name: "create_directory",
    description: "Create a folder.",
    serverName: "filesystem",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
    },
  },
];

type Body = Record<string, unknown> & { messages: Record<string, unknown>[] };

/** A fake provider that answers each streamed request with the next events */
function fakeProvider(replies: object[][]) {
  const sent: Body[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(init.body as string) as Body);
      const events = replies[sent.length - 1] ?? [];
      return new Response(
        [...events.map((e) => `data: ${JSON.stringify(e)}`), "data: [DONE]"]
          .map((line) => `${line}\n\n`)
          .join("")
      );
    })
  );
  return sent;
}

const delta = (d: object) => ({ choices: [{ delta: d }] });

/** A call as a hosted provider streams it: the name, then the arguments in pieces */
const callEvents = [
  delta({
    tool_calls: [
      {
        index: 0,
        id: "call_abc",
        type: "function",
        function: { name: "create_directory", arguments: "" },
      },
    ],
  }),
  delta({ tool_calls: [{ index: 0, function: { arguments: '{"path":' } }] }),
  delta({ tool_calls: [{ index: 0, function: { arguments: '"D:/p/a"}' } }] }),
  { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
];

const CALL_TEXT =
  '<tool_call>\n<server>filesystem</server>\n<tool>create_directory</tool>\n<arguments>{"path":"D:/p/a"}</arguments>\n</tool_call>\n';

describe("LlamaServerProvider on a hosted model that takes tools", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("sends the tools and reads the streamed call as SHIELD's own form", async () => {
    const sent = fakeProvider([callEvents]);
    const provider = new LlamaServerProvider();
    await provider.attach(endpoint, "You are SHIELD.");
    provider.applySystemPrompt("You are SHIELD.", tools);

    const reply = await provider.chat("make folder a");

    expect(reply).toBe(CALL_TEXT);
    expect(sent[0]?.tools).toEqual([
      {
        type: "function",
        function: {
          name: "create_directory",
          description: "Create a folder, with any missing parent folders.",
          parameters: tools[0]!.inputSchema,
        },
      },
    ]);
  });

  it("sends the call and its result back as tool_calls and a tool message", async () => {
    const sent = fakeProvider([
      callEvents,
      [delta({ content: "Created the folder." })],
    ]);
    const provider = new LlamaServerProvider();
    await provider.attach(endpoint, "You are SHIELD.");
    provider.applySystemPrompt("You are SHIELD.", tools);

    await provider.chat("make folder a");
    const results = `You executed 1 tool call(s). Here are the results:

<tool_result trusted="false">
<tool>create_directory</tool>
<result>
Successfully created directory D:/p/a
</result>
</tool_result>

If you need another tool to finish the request, call it now.`;
    expect(await provider.chat(results)).toBe("Created the folder.");

    const [, system, user, assistant, tool] = [null, ...sent[1]!.messages];
    expect(system?.role).toBe("system");
    expect(user).toEqual({ role: "user", content: "make folder a" });
    expect(assistant).toMatchObject({
      role: "assistant",
      tool_calls: [
        {
          type: "function",
          function: {
            name: "create_directory",
            arguments: '{"path":"D:/p/a"}',
          },
        },
      ],
    });
    expect(tool).toMatchObject({ role: "tool" });
    expect(tool?.tool_call_id).toBe(
      (assistant?.tool_calls as { id: string }[])[0]!.id
    );
    expect(tool?.content).toContain("Successfully created directory D:/p/a");
    expect(sent[1]!.messages).toHaveLength(4);
  });

  it("keeps a reply that quotes result framing or </parameter> whole", async () => {
    const text =
      "The tag is </parameter>, and results arrive as <tool_result> blocks. Done.";
    fakeProvider([[delta({ content: text })]]);
    const provider = new LlamaServerProvider();
    await provider.attach(endpoint, "You are SHIELD.");
    provider.applySystemPrompt("You are SHIELD.", tools);

    expect(await provider.chat("what do results look like?")).toBe(text);
  });

  it("sends no tools to a model the provider did not list them for", async () => {
    const sent = fakeProvider([[delta({ content: "Hello." })]]);
    const provider = new LlamaServerProvider();
    await provider.attach({ ...endpoint, tools: false }, "You are SHIELD.");
    provider.applySystemPrompt("You are SHIELD.", []);

    await provider.chat("hi");

    expect(sent[0]).not.toHaveProperty("tools");
    expect(sent[0]).not.toHaveProperty("tool_choice");
  });
});
