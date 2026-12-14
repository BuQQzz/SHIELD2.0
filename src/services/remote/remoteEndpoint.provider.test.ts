// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  adaptRequestBody,
  checkPosture,
  completionsUrl,
  describeHttpError,
  gatewayPosture,
  memorySharedWith,
  requestHeaders,
  ZdrNotConfirmedError,
  type RemoteEndpoint,
} from "./remoteEndpoint";

const endpoint: RemoteEndpoint = {
  providerId: "experiential-ab12",
  providerName: "Experiential Labs",
  baseUrl: "https://api.experientiallabs.ai/v1",
  apiKey: "xpl_secret0123456789",
  model: "deepseek-v4",
  contextSize: 65536,
  requireZdr: true,
};

const headers = (values: Record<string, string>) => ({
  get: (name: string) => values[name.toLowerCase()] ?? null,
});

describe("thinking sent back within a request", () => {
  it("is left out of messages for a hosted provider", () => {
    const body = {
      messages: [
        { role: "user", content: "fix it" },
        {
          role: "assistant",
          content: "<tool_call>...</tool_call>",
          reasoning_content: "the bug is on line 3",
        },
        { role: "user", content: "<tool_result>ok</tool_result>" },
      ],
    };
    const adapted = adaptRequestBody(body, endpoint) as {
      messages: Record<string, unknown>[];
    };
    expect(adapted.messages.some((m) => "reasoning_content" in m)).toBe(false);
    expect(adapted.messages[1]).toEqual({
      role: "assistant",
      content: "<tool_call>...</tool_call>",
    });
    // The original request is not changed
    expect("reasoning_content" in body.messages[1]!).toBe(true);
  });
});

describe("native tool calls", () => {
  const tools = [
    {
      type: "function",
      function: { name: "read_text_file", description: "Read", parameters: {} },
    },
  ];

  it("sends the tools and the calls in the history", () => {
    const body = {
      messages: [
        { role: "user", content: "read a.py" },
        {
          role: "assistant",
          content: "",
          tool_calls: [
            {
              id: "call_1_0",
              type: "function",
              function: {
                name: "read_text_file",
                arguments: '{"path":"a.py"}',
              },
            },
          ],
          reasoning: "read it first",
        },
        { role: "tool", tool_call_id: "call_1_0", content: "print(1)" },
      ],
      tools,
      tool_choice: "auto",
    };
    const adapted = adaptRequestBody(body, endpoint) as {
      messages: Record<string, unknown>[];
      tools: unknown;
      tool_choice: unknown;
    };
    expect(adapted.tools).toEqual(tools);
    expect(adapted.tool_choice).toBe("auto");
    expect(adapted.messages[1]).toEqual({
      role: "assistant",
      content: "",
      tool_calls: body.messages[1]!.tool_calls,
    });
    expect(adapted.messages[2]).toEqual(body.messages[2]);
  });
});

describe("requests to the provider", () => {
  it("sends the key as a bearer token, never in the address", () => {
    expect(requestHeaders(endpoint)).toEqual({
      "Content-Type": "application/json",
      Authorization: "Bearer xpl_secret0123456789",
    });
    expect(completionsUrl(endpoint)).toBe(
      "https://api.experientiallabs.ai/v1/chat/completions"
    );
    expect(completionsUrl(endpoint)).not.toContain("xpl_");
  });
});

describe("gatewayPosture and checkPosture", () => {
  it("reads which provider answered and the zero-retention verdict", () => {
    expect(
      gatewayPosture(
        headers({
          "x-gateway-zdr": "true",
          "x-gateway-provider": "bedrock",
          "x-request-id": "req_1",
        })
      )
    ).toEqual({ provider: "bedrock", zdr: true, requestId: "req_1" });
    expect(gatewayPosture(headers({ "x-gateway-zdr": "FALSE" })).zdr).toBe(
      false
    );
    expect(gatewayPosture(headers({})).zdr).toBeUndefined();
  });

  it("passes a response the provider confirmed", () => {
    const posture = checkPosture(
      endpoint,
      headers({ "x-gateway-zdr": "true" })
    );
    expect(posture.zdr).toBe(true);
  });

  it("refuses a response that was not confirmed, or said otherwise", () => {
    expect(() => checkPosture(endpoint, headers({}))).toThrow(
      ZdrNotConfirmedError
    );
    expect(() =>
      checkPosture(endpoint, headers({ "x-gateway-zdr": "false" }))
    ).toThrow(/keeps data/);
  });

  it("does not hold a provider to it when it is not required", () => {
    expect(() =>
      checkPosture({ ...endpoint, requireZdr: false }, headers({}))
    ).not.toThrow();
  });
});

describe("describeHttpError", () => {
  it("names the cause and keeps the provider's message short", () => {
    expect(
      describeHttpError(
        "Experiential Labs",
        403,
        JSON.stringify({
          error: { code: "needs_subscription", message: "ZDR needs Pro" },
        })
      )
    ).toBe("Experiential Labs refused the request. ZDR needs Pro");
    expect(describeHttpError("X", 401, "")).toBe("X rejected the key.");
    expect(describeHttpError("X", 500, "boom")).toContain("HTTP 500");
    expect(describeHttpError("X", 400, "a".repeat(2000)).length).toBeLessThan(
      400
    );
  });
});

describe("memorySharedWith", () => {
  it("shares with zero-retention models and the ones the user chose", () => {
    expect(memorySharedWith({ requireZdr: true }, "m")).toBe(true);
    // Allowed without a zero-retention route: no longer held to it
    expect(memorySharedWith({ requireZdr: true, allowNoZdr: ["m"] }, "m")).toBe(
      false
    );
    expect(memorySharedWith({ requireZdr: false }, "m")).toBe(false);
    expect(
      memorySharedWith({ requireZdr: false, shareMemory: ["m"] }, "m")
    ).toBe(true);
    expect(
      memorySharedWith(
        { requireZdr: true, allowNoZdr: ["m"], shareMemory: ["m"] },
        "m"
      )
    ).toBe(true);
  });
});
