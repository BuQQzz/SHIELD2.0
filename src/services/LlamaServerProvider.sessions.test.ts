// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LlamaServerProvider } from "./LlamaServerProvider";
import { NUDGE_NOTE } from "./llamaServer/rescue";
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

describe("LlamaServerProvider forked sessions", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("gives a session its own prompt and history, and leaves the main chat alone", async () => {
    const { provider, sent } = connected(4000, "", "done");
    provider.applySystemPrompt("You are the orchestrator.");
    await provider.chat("plan the work");

    const session = provider.fork("You are the coder.");
    await session.chat("write add.sh");
    await session.chat("now the tests");
    await provider.chat("and then?");

    const sessionRequests = sent.filter((r) =>
      r.messages[0]?.content.includes("coder")
    );
    expect(sessionRequests).toHaveLength(2);
    // the second coder request carries the coder's first turn, nothing of the orchestrator's
    expect(sessionRequests[1]?.messages.map((m) => m.content)).toEqual([
      "You are the coder.",
      "write add.sh",
      "done",
      "now the tests",
    ]);
    const mainRequests = sent.filter((r) =>
      r.messages[0]?.content.includes("orchestrator")
    );
    expect(mainRequests.at(-1)?.messages.map((m) => m.content)).toEqual([
      "You are the orchestrator.",
      "plan the work",
      "done",
      "and then?",
    ]);
  });

  it("sends an agent its own tools natively, and none to a text-form agent", async () => {
    const { provider, sent } = connected(4000, "", "done");
    const read = {
      name: "read_text_file",
      description: "Read a file",
      inputSchema: { type: "object", properties: { path: { type: "string" } } },
    };
    const native = provider.fork("You are the coder.", { tools: [read] });
    await native.chat("read a.sh");
    const text = provider.fork("You are the tester.");
    await text.chat("run the tests");

    expect(sent[0]?.tools?.map((t) => t.function.name)).toEqual([
      "read_text_file",
    ]);
    expect(sent[1]?.tools).toBeUndefined();
  });

  it("measures how full the window is from the server's own count", async () => {
    const { provider } = connected(4000, "", "ok");
    const session = provider.fork("You are the tester.");
    expect(session.getMeasuredContext()).toEqual({ used: 0, size: 4000 });
    await session.chat("run the tests");
    // the fake server reports 100 prompt + 5 reply tokens; the reply is
    // "ok", one token as it stays in the history (nextPromptTokens)
    expect(session.getMeasuredContext()).toEqual({ used: 101, size: 4000 });
    expect(provider.getMeasuredContext().used).toBe(0);
  });

  it("follows the server it was forked from, and cannot start or stop it", async () => {
    const { provider } = connected(4000);
    const session = provider.fork("x");
    expect(session.isRunning()).toBe(true);

    await session.stop();
    expect(provider.isRunning()).toBe(true);
    await expect(
      session.load({ modelPath: "m.gguf", contextSize: 1, systemPrompt: "x" })
    ).rejects.toThrow("cannot start a server");

    Object.assign(provider, { process: { exitCode: 1 } });
    expect(session.isRunning()).toBe(false);
    expect(() => provider.fork("y")).toThrow("No model loaded");
  });

  it("keeps a sub-agent's whole history instead of clearing or summarising it", async () => {
    const call = (file: string) =>
      `<tool_call>\n<server>filesystem</server>\n<tool>read_text_file</tool>\n<arguments>{"path":"/p/${file}"}</arguments>\n</tool_call>`;
    const result = (body: string) =>
      `<tool_result trusted="false">\n<tool>read_text_file</tool>\n<result>\n${body}\n</result>\n</tool_result>`;
    const history = [
      user("read the four files"),
      assistant(call("a.js")),
      user(result("a".repeat(1000))),
      assistant(call("b.js")),
      user(result("b".repeat(700))),
      assistant(call("c.js")),
      user(result("c".repeat(700))),
      assistant(call("d.js")),
      user(result("d".repeat(700))),
      assistant("Read them all."),
    ];
    const { provider, sent } = connected(2200);

    const plain = provider.fork("You are the coder.");
    plain.setChatHistory(history);
    await plain.chat("thanks");
    const keeping = provider.fork("You are the coder.", {
      keepWholeHistory: true,
    });
    keeping.setChatHistory(history);
    await keeping.chat("thanks");

    const turnsOf = (request: SentRequest | undefined) =>
      request?.messages.slice(1).map((m) => m.content) ?? [];
    expect(turnsOf(sent[0])[2]).toContain("removed from your context");
    expect(turnsOf(sent[1])[2]).toContain("a".repeat(1000));
    expect(turnsOf(sent[1])[4]).toContain("b".repeat(700));
  });
});

// The stuck bar (rescue.ts): the user cuts off one request, not the turn
describe("LlamaServerProvider a request the user rescues", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /**
   * The first request writes "going round" and then hangs until cut off;
   * every later one answers "done"
   */
  function stuckOnce() {
    const provider = new LlamaServerProvider();
    Object.assign(provider, {
      process: { exitCode: null },
      baseUrl: "http://server",
      contextSize: 32768,
    });
    const sent: (SentRequest & {
      chat_template_kwargs?: { enable_thinking: boolean };
    })[] = [];
    const urls: string[] = [];
    const encoder = new TextEncoder();
    const line = (event: object) =>
      encoder.encode(`data: ${JSON.stringify(event)}\n\n`);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        urls.push(url);
        sent.push(JSON.parse(init.body as string));
        const first = sent.length === 1;
        const body = new ReadableStream({
          start(controller) {
            if (!first) {
              controller.enqueue(
                line({ choices: [{ delta: { content: "done" } }] })
              );
              controller.close();
              return;
            }
            controller.enqueue(
              line({ choices: [{ delta: { content: "going round" } }] })
            );
            init.signal?.addEventListener("abort", () =>
              controller.error(new DOMException("aborted", "AbortError"))
            );
          },
        });
        return new Response(body);
      })
    );
    vi.spyOn(console, "log").mockImplementation(() => {});
    return { provider, sent, urls };
  }

  const writing = (provider: LlamaServerProvider) =>
    vi.waitFor(() => expect(provider.requestStatus()?.phase).toBe("writing"));

  it("has nothing to cut off when no request runs", () => {
    const { provider } = stuckOnce();
    expect(provider.requestStatus()).toBeNull();
    expect(provider.rescue("nudge")).toBe(false);
  });

  it("nudge: sends the message again without thinking, with a note", async () => {
    const { provider, sent } = stuckOnce();
    const reply = provider.chat("fix calc.py");
    await writing(provider);
    expect(provider.requestStatus()?.agent).toBe(false);

    expect(provider.rescue("nudge")).toBe(true);
    expect(await reply).toBe("done");
    expect(sent).toHaveLength(2);
    expect(sent[1]!.messages.at(-1)?.content).toBe(`fix calc.py${NUDGE_NOTE}`);
    expect(sent[1]!.chat_template_kwargs).toEqual({ enable_thinking: false });
    expect(provider.requestStatus()).toBeNull();
  });

  it("skip: ends an agent's request with what was written, and sends nothing more", async () => {
    const { provider, sent } = stuckOnce();
    const reply = provider.fork("You are the coder.").chat("fix calc.py");
    await writing(provider);

    expect(provider.rescue("skip")).toBe(true);
    expect(await reply).toBe("going round");
    expect(sent).toHaveLength(1);
  });

  // The bar offered Skip for the coder's request; by the click the
  // orchestrator's was the one running
  it("skip: leaves a request that is not an agent's alone", async () => {
    const { provider } = stuckOnce();
    void provider.chat("fix calc.py").catch(() => {});
    await writing(provider);

    expect(provider.rescue("skip")).toBe(false);
    expect(provider.requestStatus()).not.toBeNull();
    provider.stopGeneration();
  });

  it("restart: restarts the server and sends the same message again", async () => {
    const { provider, sent } = stuckOnce();
    const restart = vi
      .spyOn(provider, "restartServer")
      .mockResolvedValue(undefined);
    const reply = provider.chat("fix calc.py");
    await writing(provider);

    provider.rescue("restart");
    expect(await reply).toBe("done");
    expect(restart).toHaveBeenCalledTimes(1);
    expect(sent[1]!.messages.at(-1)?.content).toBe("fix calc.py");
  });

  it("reaches an agent's request from the main server, which a restart moves", async () => {
    const { provider, urls } = stuckOnce();
    vi.spyOn(provider, "restartServer").mockImplementation(async () => {
      Object.assign(provider, { baseUrl: "http://restarted" });
    });
    const agent = provider.fork("You are the coder.");
    const reply = agent.chat("fix calc.py");
    await writing(provider);
    expect(provider.requestStatus()?.agent).toBe(true);

    expect(provider.rescue("restart")).toBe(true);
    expect(await reply).toBe("done");
    expect(urls[1]).toBe("http://restarted/v1/chat/completions");
  });
});
