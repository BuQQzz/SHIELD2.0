// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LlamaServerProvider } from "./LlamaServerProvider";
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

describe("a reply that repeats the last one", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const read =
    'Let me read the file.\n\n<tool_call>\n<server>filesystem</server>\n<tool>read_text_file</tool>\n<arguments>{"path":"/p/a.md"}</arguments>\n</tool_call>';

  it("is asked for once more when it repeats a call, sampled more loosely", async () => {
    const { provider, sent } = connected(8000, "", read);
    provider.setChatHistory([user("add a section"), assistant(read)]);

    await provider.chat("You already made this exact call");

    const chats = sent.filter((b) => b.stream) as (SentRequest & {
      temperature?: number;
    })[];
    expect(chats).toHaveLength(2);
    expect(chats[1]!.temperature).toBeCloseTo(1);
    // Kept, the second time: once is all it is asked again
    expect(provider["history"].at(-1)?.content).toBe(read);
  });

  it("is kept at once when it differs, or is a plain answer", async () => {
    const { provider, sent } = connected(8000, "", "Done.");
    provider.setChatHistory([user("add a section"), assistant(read)]);
    await provider.chat("the file");
    provider.setChatHistory([user("thanks"), assistant("Done.")]);
    await provider.chat("thanks again");

    expect(sent.filter((b) => b.stream)).toHaveLength(2);
  });
});

describe("the history with native calls", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const call =
    '<tool_call>\n<server>filesystem</server>\n<tool>read_text_file</tool>\n<arguments>{"path":"/p/a.md"}</arguments>\n</tool_call>';
  const result =
    'You executed 1 tool call(s). Here are the results:\n\n<tool_result trusted="false">\n<tool>read_text_file</tool>\n<result>\n# Kit\n</result>\n</tool_result>';

  it("is sent as tool_calls and tool messages, and kept as text", async () => {
    const { provider, sent } = connected(8000);
    provider.applySystemPrompt("You are SHIELD.", [
      { name: "read_text_file", description: "Read", inputSchema: {} },
    ]);
    provider.setChatHistory([user("read a.md"), assistant(call)]);

    await provider.chat(result);

    const messages = sent[0]!.messages as unknown as Record<string, unknown>[];
    expect(messages.map((m) => m.role)).toEqual([
      "system",
      "user",
      "assistant",
      "tool",
    ]);
    expect(messages[2]!.tool_calls).toHaveLength(1);
    expect(provider["history"][1]!.content).toBe(call);
  });

  it("stays text for a model without native calls", async () => {
    const { provider, sent } = connected(8000);
    provider.setChatHistory([user("read a.md"), assistant(call)]);

    await provider.chat(result);

    expect(sent[0]!.messages.map((m) => m.role)).toEqual([
      "system",
      "user",
      "assistant",
      "user",
    ]);
  });
});

describe("the note for a reopened chat", () => {
  const WINDOW = 1000;
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("asks for a new note with the system message the server has read", async () => {
    const capsule = {
      requests: ["old question"],
      earlierRequests: 0,
      steps: [],
      earlierSteps: 0,
      note: "State: old question answered.",
      modelHistory: [
        user("kept question"),
        assistant("Kept answer. ".repeat(60)),
      ],
      replacedEntries: 2,
    };
    const { provider, sent } = connected(WINDOW, "State: all answered.");
    provider.setChatHistory([
      user("old question"),
      assistant("Old answer."),
      user("kept question"),
      assistant("Kept answer. ".repeat(60)),
      user("saved request"),
      { ...assistant("Saved reply. ".repeat(30)), capsule },
    ]);
    await provider.chat("new turn");
    const before = sent.at(-1)!;
    await provider.chat("z".repeat(1500));

    // Going back to the saved capsule was not enough: a note was asked for
    const note = sent.find((request) => !request.stream);
    expect(note).toBeDefined();
    expect(note!.messages[0]?.content).toBe(before.messages[0]?.content);
    expect(sent.at(-1)!.messages[0]?.content).toContain("Earlier in this");
  });
});
