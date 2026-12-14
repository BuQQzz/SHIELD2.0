// @vitest-environment node
import { describe, it, expect } from "vitest";
import {
  buildServerArgs,
  serverEnv,
  defaultThreads,
  findLlamaServer,
  locateLlamaServer,
  resolveSpeculative,
  speculativeArgs,
} from "./launch";
import { chunkProgress, SseParser } from "./sse";

describe("buildServerArgs", () => {
  const args = buildServerArgs({
    modelPath: "D:/m.gguf",
    contextSize: 32768,
    port: 51234,
    threads: 8,
  });
  const value = (flag: string) => args[args.indexOf(flag) + 1];

  it("listens on localhost only", () => {
    expect(value("--host")).toBe("127.0.0.1");
    expect(value("--port")).toBe("51234");
  });

  it("uses the measured profile", () => {
    expect(value("--ctx-size")).toBe("32768");
    expect(value("--fit")).toBe("on");
    expect(value("--parallel")).toBe("1");
    expect(value("--ubatch-size")).toBe("2048");
    expect(value("--spec-type")).toBe("ngram-mod");
    expect(value("--threads")).toBe("8");
  });

  it("puts every layer on the GPU, with the model's batch size, for a fixed placement", () => {
    const fixed = buildServerArgs({
      modelPath: "m.gguf",
      contextSize: 24576,
      port: 1,
      threads: 4,
      placement: { allLayersOnGpu: true, ubatchSize: 512 },
    });
    const at = (flag: string) => fixed[fixed.indexOf(flag) + 1];
    expect(at("--fit")).toBe("off");
    expect(at("--n-gpu-layers")).toBe("all");
    expect(at("--ubatch-size")).toBe("512");
    expect(args).not.toContain("--n-gpu-layers");
  });

  it("keeps the cache in 8 bits and turns CUDA graphs off when the placement says so", () => {
    const placement = {
      allLayersOnGpu: true as const,
      ubatchSize: 512,
      kvCacheType: "q8_0" as const,
      cudaGraphs: false as const,
    };
    const fixed = buildServerArgs({
      modelPath: "m.gguf",
      contextSize: 16384,
      port: 1,
      threads: 4,
      placement,
    });
    const at = (flag: string) => fixed[fixed.indexOf(flag) + 1];
    expect(at("--cache-type-k")).toBe("q8_0");
    expect(at("--cache-type-v")).toBe("q8_0");
    expect(args).not.toContain("--cache-type-k");

    expect(serverEnv(placement, { PATH: "/bin" })).toEqual({
      PATH: "/bin",
      GGML_CUDA_DISABLE_GRAPHS: "1",
    });
    const env = { PATH: "/bin" };
    expect(serverEnv({ allLayersOnGpu: true, ubatchSize: 512 }, env)).toBe(env);
  });

  // llama-server cuts a thought off at the budget and the model carries on
  // thinking in the visible answer, so it is not on unless asked for
  it("does not cap thinking by default, and passes a budget only when given one", () => {
    expect(args).not.toContain("--reasoning-budget");
    const custom = buildServerArgs({
      modelPath: "m.gguf",
      contextSize: 8192,
      port: 1,
      threads: 4,
      reasoningBudget: 256,
    });
    expect(custom[custom.indexOf("--reasoning-budget") + 1]).toBe("256");
    expect(custom).toContain("--reasoning-budget-message");
  });

  it("leaves speculative decoding off only when asked", () => {
    const off = buildServerArgs({
      modelPath: "m.gguf",
      contextSize: 8192,
      port: 1,
      threads: 4,
      speculative: { type: "none" },
    });
    expect(off).not.toContain("--spec-type");
    expect(args).toContain("--spec-type");
  });

  it("drafts with the model's MTP head when the profile asks, with PrismML's preset values by default", () => {
    const mtp = buildServerArgs({
      modelPath: "m.gguf",
      contextSize: 8192,
      port: 1,
      threads: 4,
      speculative: { type: "draft-mtp" },
    });
    const at = mtp.indexOf("--spec-type");
    expect(mtp.slice(at, at + 8)).toEqual([
      "--spec-type",
      "draft-mtp",
      "--spec-draft-n-min",
      "0",
      "--spec-draft-n-max",
      "3",
      "--spec-draft-p-min",
      "0",
    ]);
    expect(mtp.filter((arg) => arg === "--spec-type")).toHaveLength(1);
    expect(
      speculativeArgs({
        type: "draft-mtp",
        draftMin: 1,
        draftMax: 5,
        pMin: 0.5,
      })
    ).toEqual([
      "--spec-type",
      "draft-mtp",
      "--spec-draft-n-min",
      "1",
      "--spec-draft-n-max",
      "5",
      "--spec-draft-p-min",
      "0.5",
    ]);
  });

  it("sets --min-p only when the profile gives one", () => {
    expect(args).not.toContain("--min-p");
    const withMinP = buildServerArgs({
      modelPath: "m.gguf",
      contextSize: 8192,
      port: 1,
      threads: 4,
      minP: 0,
    });
    expect(withMinP[withMinP.indexOf("--min-p") + 1]).toBe("0");
  });

  it("never fixes a layer placement that could spill out of VRAM", () => {
    expect(args).not.toContain("--n-gpu-layers");
    expect(args).not.toContain("--n-cpu-moe");
  });
});

describe("resolveSpeculative", () => {
  const mtp = { type: "draft-mtp" as const, draftMax: 3 };
  const newHelp = "--spec-type [none|ngram-mod|draft-mtp|...]";
  const oldHelp = "--spec-type [none|ngram-cache|ngram-mod]";

  it("uses ngram-mod when the profile names nothing", () => {
    expect(resolveSpeculative(undefined, null, {})).toEqual({
      speculative: { type: "ngram-mod" },
    });
  });

  it("keeps draft-mtp on a build that lists it", () => {
    expect(resolveSpeculative(mtp, newHelp, {})).toEqual({ speculative: mtp });
  });

  it("falls back to ngram-mod, saying why, on a build without it or whose help could not be read", () => {
    for (const help of [oldHelp, null]) {
      const result = resolveSpeculative(mtp, help, {});
      expect(result.speculative).toEqual({ type: "ngram-mod" });
      expect(result.note).toMatch(/no draft-mtp/);
    }
  });

  it("turns it off for every model with SHIELD_SPEC_TYPE=none", () => {
    expect(
      resolveSpeculative(mtp, newHelp, { SHIELD_SPEC_TYPE: "none" })
    ).toEqual({ speculative: { type: "none" } });
  });
});

describe("defaultThreads", () => {
  it("uses half the logical CPUs, at most 8", () => {
    expect(defaultThreads(24)).toBe(8);
    expect(defaultThreads(8)).toBe(4);
    expect(defaultThreads(1)).toBe(1);
  });
});

describe("findLlamaServer", () => {
  it("prefers SHIELD_LLAMA_SERVER", () => {
    expect(
      findLlamaServer(
        { SHIELD_LLAMA_SERVER: "C:/x/llama-server.exe" },
        () => true
      )
    ).toBe("C:/x/llama-server.exe");
  });

  it("returns undefined when nothing exists", () => {
    expect(findLlamaServer({}, () => false)).toBeUndefined();
  });

  it("takes SHIELD's installed build", () => {
    expect(
      locateLlamaServer({}, () => true, "C:/shield/runtime/llama-server.exe")
    ).toEqual({
      binary: "C:/shield/runtime/llama-server.exe",
      source: "managed",
    });
  });

  it("keeps SHIELD_LLAMA_SERVER ahead of the installed build", () => {
    expect(
      locateLlamaServer(
        { SHIELD_LLAMA_SERVER: "C:/x/llama-server.exe" },
        () => true,
        "C:/shield/runtime/llama-server.exe"
      )?.source
    ).toBe("env");
  });

  it("finds none when the installed build's file is gone", () => {
    expect(
      locateLlamaServer({}, (file) => !file.includes("shield"), "C:/shield/x")
    ).toBeUndefined();
  });

  it("never picks up the Bonsai demo's own older build (2026-11-14)", () => {
    // Every file exists, but nothing is set or installed
    expect(locateLlamaServer({}, () => true, undefined)).toBeUndefined();
  });
});

describe("SseParser", () => {
  it("joins events split across chunks", () => {
    const parser = new SseParser();
    expect(parser.push('data: {"choices":[{"delta":{"content":"He')).toEqual(
      []
    );
    const chunks = parser.push(
      'llo"}}]}\n\ndata: {"choices":[{"delta":{"content":" world"}}]}\n\n'
    );
    expect(chunks.map((c) => c.choices?.[0]?.delta?.content)).toEqual([
      "Hello",
      " world",
    ]);
  });

  it("skips [DONE], comments and malformed events", () => {
    const parser = new SseParser();
    expect(
      parser.push(
        ': ping\ndata: {broken\ndata: {"usage":{"prompt_tokens":3,"completion_tokens":2}}\ndata: [DONE]\n'
      )
    ).toEqual([{ usage: { prompt_tokens: 3, completion_tokens: 2 } }]);
  });

  it("handles CRLF line endings", () => {
    const parser = new SseParser();
    expect(parser.push('data: {"choices":[]}\r\n\r\n')).toEqual([
      { choices: [] },
    ]);
  });
});

// Shaped like llama-server b10685's chunks with return_progress and
// timings_per_token (probed 2026-09-25)
const timings = (predicted_n: number, predicted_per_second = 0) => ({
  prompt_n: 20,
  prompt_ms: 18,
  predicted_n,
  predicted_ms: 1,
  predicted_per_second,
});

describe("chunkProgress", () => {
  it("reports reading, counting the cached part as read", () => {
    expect(
      chunkProgress(
        {
          choices: [{ delta: { content: null } }],
          timings: timings(0),
          prompt_progress: {
            total: 1545,
            cache: 1525,
            processed: 1525,
            time_ms: 0,
          },
        },
        0
      )
    ).toEqual({
      phase: "reading",
      done: 1525,
      total: 1545,
      cached: 1525,
      contextUsed: 1525,
    });
  });

  it("reports each generated token on top of the prompt", () => {
    expect(
      chunkProgress(
        {
          choices: [{ delta: { content: "1" } }],
          timings: timings(5, 24.5),
        },
        1545
      )
    ).toEqual({
      phase: "writing",
      generated: 5,
      tokensPerSecond: 24.5,
      contextUsed: 1550,
    });
  });

  it("counts generated tokens even when no text is streamed (thinking)", () => {
    expect(
      chunkProgress(
        {
          choices: [{ delta: { reasoning_content: "hmm" } }],
          timings: timings(3),
        },
        100
      )?.phase
    ).toBe("writing");
  });

  it("says nothing for a chunk with neither", () => {
    expect(chunkProgress({ choices: [] }, 100)).toBeNull();
    expect(chunkProgress({ timings: timings(0) }, 100)).toBeNull();
  });
});
