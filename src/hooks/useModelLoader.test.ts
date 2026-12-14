import { describe, expect, it } from "vitest";
import type { ModelSettings } from "../types/settings";
import { loadOptionsFor } from "./useModelLoader";

const settings = (extra: Partial<ModelSettings>): ModelSettings => ({
  temperature: 0.7,
  topP: 0.9,
  topK: 40,
  repeatPenalty: 1.1,
  contextLength: 4096,
  maxTokens: 2048,
  ...extra,
});

describe("loadOptionsFor", () => {
  it("leaves everything to the profile by default", () => {
    expect(loadOptionsFor(settings({}), "bonsai-2.5-27b")).toEqual({
      contextSize: undefined,
    });
  });

  it("passes the chosen context and drafting off for that model only", () => {
    const model = settings({
      contextByModel: { "bonsai-2.5-27b": 32768 },
      draftingOff: ["bonsai-2.5-27b"],
    });
    expect(loadOptionsFor(model, "bonsai-2.5-27b")).toEqual({
      contextSize: 32768,
      speculative: "off",
    });
    expect(loadOptionsFor(model, "gemma-4-12b")).toEqual({
      contextSize: undefined,
    });
  });
});
