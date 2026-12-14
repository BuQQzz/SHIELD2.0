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

  it("drops a call cut off by the reply limit and asks once for smaller pieces", async () => {
    const bodies: Sent["body"][] = [];
    let cut = 1;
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
        bodies.push(JSON.parse(init.body as string) as Sent["body"]);
        const events =
          cut-- > 0
            ? [
                piece(
                  '{"path":"/p/big.js","content":"line 1\\nline',
                  "write_file"
                ),
                { choices: [{ delta: {}, finish_reason: "length" }] },
              ]
            : [
                piece('{"path":"/p/big.js","content":"part 1"}', "write_file"),
                { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
              ];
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
    provider.applySystemPrompt("p", [
      {
        name: "write_file",
        description: "Write",
        inputSchema: { type: "object" },
      },
    ]);
    const reply = await provider.chat("write big.js");
    expect(bodies).toHaveLength(2);
    expect(bodies[1]!.messages.at(-1)!.content).toContain(
      "cut off and not run"
    );
    expect(reply).toContain('"content":"part 1"}');
    expect(reply).not.toContain("line 1");
    // Cut both times: said plainly
    cut = 2;
    await expect(provider.chat("write more")).rejects.toThrow(
      /reply limit in the middle of a tool call, twice/
    );
  });

  it("takes an empty reply whose tokens went into an unseen call as a cut call", async () => {
    // At the limit: 2,000 of 2,000 tokens
    vi.stubEnv("SHIELD_HOSTED_MAX_TOKENS", "2000");
    const bodies: Sent["body"][] = [];
    let dropped = 1;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(init.body as string) as Sent["body"]);
        const events =
          dropped-- > 0
            ? [
                { choices: [{ delta: { reasoning_content: "Plan it." } }] },
                { choices: [{ delta: {}, finish_reason: "length" }] },
                {
                  choices: [],
                  usage: { prompt_tokens: 50, completion_tokens: 2000 },
                },
              ]
            : [{ choices: [{ delta: { content: "Writing it in parts." } }] }];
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
    expect(await provider.chat("write words.py")).toBe("Writing it in parts.");
    expect(bodies).toHaveLength(2);
    const last = bodies[1]!.messages.at(-1)!.content;
    expect(last).toContain("cut off and not run");
    expect(last).not.toContain("whole reply limit");
  });

  it("asks again for a call the provider lost on the way", async () => {
    const bodies: Sent["body"][] = [];
    let lost = 1;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(init.body as string) as Sent["body"]);
        const events =
          lost-- > 0
            ? [
                {
                  choices: [
                    { delta: { content: "Creating notes.txt with one line:" } },
                  ],
                },
                { choices: [{ delta: {}, finish_reason: "stop" }] },
                {
                  choices: [],
                  usage: {
                    prompt_tokens: 50,
                    completion_tokens: 222,
                    completion_tokens_details: { reasoning_tokens: 0 },
                  },
                },
              ]
            : [{ choices: [{ delta: { content: "Made it." } }] }];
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
    expect(await provider.chat("next step")).toBe("Made it.");
    expect(bodies).toHaveLength(2);
    expect(bodies[1]!.messages.at(-1)!.content).toContain(
      "the provider lost it on the way"
    );
  });

  it("sends each note once, so a provider that keeps losing calls cannot loop", async () => {
    let requests = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        requests++;
        const events = [
          { choices: [{ delta: {}, finish_reason: "length" }] },
          {
            choices: [],
            usage: {
              prompt_tokens: 50,
              completion_tokens: 46,
              completion_tokens_details: { reasoning_tokens: 0 },
            },
          },
        ];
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
    await expect(provider.chat("next step")).rejects.toThrow(
      /keeps ending deepseek-v4's replies early \(at 46 of 32768 tokens\)/
    );
    // The first try, the lost-call note, the empty-reply note
    expect(requests).toBe(3);
  });
});
