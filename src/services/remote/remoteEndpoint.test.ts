// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  adaptRequestBody,
  isRemoteModelId,
  markThinksAnyway,
  thinksAnyway,
  normaliseBaseUrl,
  parseRemoteModelId,
  remoteModelId,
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

describe("remote model ids", () => {
  it("round-trips, keeping a colon inside the model id", () => {
    const id = remoteModelId("exp-1", "llama-4:free");
    expect(id).toBe("remote:exp-1:llama-4:free");
    expect(isRemoteModelId(id)).toBe(true);
    expect(parseRemoteModelId(id)).toEqual({
      providerId: "exp-1",
      model: "llama-4:free",
    });
  });

  it("leaves a library model id alone", () => {
    expect(isRemoteModelId("qwen3-coder-30b")).toBe(false);
    expect(parseRemoteModelId("qwen3-coder-30b")).toBeNull();
  });

  it("rejects an id with no provider or no model", () => {
    expect(parseRemoteModelId("remote:")).toBeNull();
    expect(parseRemoteModelId("remote::model")).toBeNull();
    expect(parseRemoteModelId("remote:provider:")).toBeNull();
  });
});

describe("normaliseBaseUrl", () => {
  it("drops a trailing slash", () => {
    expect(normaliseBaseUrl("https://api.example.com/v1/")).toBe(
      "https://api.example.com/v1"
    );
    expect(normaliseBaseUrl(" https://api.example.com ")).toBe(
      "https://api.example.com"
    );
  });

  it("allows plain http only for this computer", () => {
    expect(normaliseBaseUrl("http://127.0.0.1:8000/v1")).toBe(
      "http://127.0.0.1:8000/v1"
    );
    expect(normaliseBaseUrl("http://localhost:8000/v1")).toBe(
      "http://localhost:8000/v1"
    );
    expect(() => normaliseBaseUrl("http://api.example.com/v1")).toThrow(
      /https/
    );
    expect(() => normaliseBaseUrl("http://127.0.0.1.evil.com/v1")).toThrow(
      /https/
    );
  });

  it("refuses a key in the address, a query, or a non-address", () => {
    expect(() => normaliseBaseUrl("https://user:pw@api.example.com")).toThrow(
      /keys and passwords/
    );
    expect(() =>
      normaliseBaseUrl("https://api.example.com/v1?key=abc")
    ).toThrow(/query/);
    expect(() => normaliseBaseUrl("not a url")).toThrow(/valid address/);
    expect(() => normaliseBaseUrl("file:///etc/passwd")).toThrow(/https/);
  });
});

describe("adaptRequestBody", () => {
  const llamaBody = {
    messages: [{ role: "user", content: "hi" }],
    stream: true,
    stream_options: { include_usage: true },
    return_progress: true,
    timings_per_token: true,
    cache_prompt: true,
    temperature: 0.7,
    max_tokens: 512,
    top_p: 0.9,
    top_k: 40,
    repeat_penalty: 1.1,
    chat_template_kwargs: { enable_thinking: false },
  };

  it("keeps the standard fields, names the model and drops llama-server's own", () => {
    expect(
      adaptRequestBody(llamaBody, { ...endpoint, requireZdr: false })
    ).toEqual({
      model: "deepseek-v4",
      messages: [{ role: "user", content: "hi" }],
      stream: true,
      stream_options: { include_usage: true },
      temperature: 0.7,
      max_tokens: 512,
      top_p: 0.9,
      // llama-server's "no thinking" switch, as the gateway takes it
      reasoning: { effort: "none" },
    });
  });

  it("sends no thinking as the least effort to a model that thinks anyway", () => {
    const glm = { ...endpoint, providerId: "p-glm", model: "glm-flash" };
    expect(adaptRequestBody(llamaBody, glm).reasoning).toEqual({
      effort: "none",
    });
    markThinksAnyway(glm);
    expect(adaptRequestBody(llamaBody, glm).reasoning).toEqual({
      effort: "low",
    });
    // Kept for the model, also on the endpoint a reload makes
    expect(thinksAnyway({ ...glm, thinksAnyway: undefined })).toBe(true);
    expect(
      thinksAnyway({ ...glm, model: "other", thinksAnyway: undefined })
    ).toBe(false);
  });

  it("sends a thinking effort as the gateway's reasoning setting", () => {
    expect(
      adaptRequestBody({ messages: [], reasoning_effort: "high" }, endpoint)
        .reasoning
    ).toEqual({ effort: "high" });
  });

  it("leaves the reasoning setting out once the provider refused it", () => {
    expect(
      adaptRequestBody(llamaBody, { ...endpoint, reasoningRejected: true })
    ).not.toHaveProperty("reasoning");
  });

  it("asks for zero data retention when it is required", () => {
    expect(adaptRequestBody(llamaBody, endpoint).provider).toEqual({
      zdr: true,
    });
  });

  it("leaves tool definitions out only for a model that takes none", () => {
    const withTools = {
      ...llamaBody,
      tools: [{ type: "function", function: { name: "read_text_file" } }],
      tool_choice: "none",
    };
    // The provider did not say: sent
    expect(adaptRequestBody(withTools, endpoint).tools).toEqual(
      withTools.tools
    );
    const adapted = adaptRequestBody(withTools, { ...endpoint, tools: true });
    expect(adapted.tools).toEqual(withTools.tools);
    expect(adapted.tool_choice).toBe("none");
    // It listed what the model takes, without tools: left out
    const none = adaptRequestBody(withTools, { ...endpoint, tools: false });
    expect(none).not.toHaveProperty("tools");
    expect(none).not.toHaveProperty("tool_choice");
  });

  it("does not ask when it is not required", () => {
    expect(
      adaptRequestBody(llamaBody, { ...endpoint, requireZdr: false })
    ).not.toHaveProperty("provider");
  });

  it("leaves out a field the request did not set", () => {
    const adapted = adaptRequestBody({ messages: [] }, endpoint);
    expect(Object.keys(adapted).sort()).toEqual([
      "messages",
      "model",
      "provider",
    ]);
  });
});
