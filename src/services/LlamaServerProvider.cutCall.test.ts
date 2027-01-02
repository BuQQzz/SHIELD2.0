// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { LlamaServerProvider } from "./LlamaServerProvider";

describe("LlamaServerProvider a local native call cut by the reply limit", () => {
  afterEach(() => vi.unstubAllGlobals());

  // SHIELD closes a native call's tags itself, so half a page looked whole
  // and was saved (website test, 2026-12-29)
  it("is dropped, and asked for once more in smaller pieces", async () => {
    const sent: string[] = [];
    let cut = 1;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (!url.endsWith("/v1/chat/completions")) return new Response("{}");
        const body = JSON.parse(init!.body as string) as {
          messages: { content: string }[];
        };
        sent.push(body.messages.at(-1)!.content);
        const whole = cut-- <= 0;
        const args = whole
          ? '{"path":"/p/index.html","content":"part 1"}'
          : '{"path":"/p/index.html","content":"<h1>Hi</h1>\\n<p>half';
        const events = [
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      function: { name: "write_file", arguments: args },
                    },
                  ],
                },
              },
            ],
          },
          {
            choices: [
              { delta: {}, finish_reason: whole ? "tool_calls" : "length" },
            ],
          },
        ];
        return new Response(
          [...events.map((e) => `data: ${JSON.stringify(e)}`), "data: [DONE]"]
            .map((line) => `${line}\n\n`)
            .join("")
        );
      })
    );
    const provider = new LlamaServerProvider();
    Object.assign(provider, {
      process: { exitCode: null },
      baseUrl: "http://server",
      contextSize: 32768,
      nativeTools: [
        { type: "function", function: { name: "write_file", parameters: {} } },
      ],
    });
    const reply = await provider.chat("make a page");
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain("cut off and not run");
    expect(reply).toContain('"content":"part 1"}');
    expect(reply).not.toContain("half");
    // Cut both times: said plainly
    cut = 2;
    await expect(provider.chat("again")).rejects.toThrow(
      /The model reached its reply limit in the middle of a tool call, twice/
    );
  });
});
