import { describe, it, expect } from "vitest";
import before from "./__fixtures__/catalog-before.json";
import { MODEL_CATALOG, getModelById } from "./models";
import type { ModelFile, ModelMetadata } from "./models";
import {
  promptFamilyOf,
  resolveServerProfile,
  type ServerProfile,
} from "./modelProfile";
import { detectModelFamily } from "./systemPrompts";
import { buildServerArgs } from "../services/llamaServer/launch";

const beforeVariants = before.families.flatMap(
  (family) => family.variants
) as unknown as ModelMetadata[];

/** How ModelRuntime built a load from the catalog before the resolver */
function oldLoad(model: ModelMetadata, file: ModelFile): ServerProfile {
  return {
    contextSize: file.contextSize ?? model.contextSize,
    placement: file.serverPlacement ?? model.serverPlacement,
    reasoningEffort: file.reasoningEffort ?? model.reasoningEffort,
    reasoningBudget: file.reasoningBudget,
    presencePenalty: model.presencePenalty,
  };
}

const args = (load: ServerProfile) =>
  buildServerArgs({
    modelPath: "model.gguf",
    contextSize: load.contextSize,
    port: 8080,
    threads: 8,
    placement: load.placement,
    reasoningBudget: load.reasoningBudget,
  });

describe("resolveServerProfile", () => {
  it("loads every library file exactly as before", () => {
    expect(MODEL_CATALOG.map((m) => m.id)).toEqual(
      beforeVariants.map((m) => m.id)
    );
    for (const old of beforeVariants) {
      const model = getModelById(old.id)!;
      old.files.forEach((oldFile, i) => {
        const resolved = resolveServerProfile(model, model.files[i]!);
        const expected = oldLoad(old, oldFile);
        expect(resolved).toEqual(expected);
        expect(args(resolved)).toEqual(args(expected));
      });
    }
  });

  it("lets a file override its variant, and a variant set a budget for all its files", () => {
    const variant = {
      contextSize: 32768,
      reasoningEffort: "medium",
      reasoningBudget: 2048,
      presencePenalty: 1.5,
    };
    expect(resolveServerProfile(variant, {})).toEqual({
      contextSize: 32768,
      placement: undefined,
      reasoningEffort: "medium",
      reasoningBudget: 2048,
      presencePenalty: 1.5,
    });
    expect(
      resolveServerProfile(variant, {
        contextSize: 12288,
        reasoningEffort: "low",
        reasoningBudget: 1024,
      })
    ).toMatchObject({
      contextSize: 12288,
      reasoningEffort: "low",
      reasoningBudget: 1024,
    });
  });
});

describe("prompt family", () => {
  /** The name-only guess detectModelFamily made before the catalog was read */
  function oldGuess(modelName: string) {
    const name = modelName.toLowerCase();
    if (name.includes("llama")) return "llama";
    if (name.includes("qwen")) return "qwen";
    if (name.includes("mistral") || name.includes("mixtral")) return "mistral";
    if (name.includes("phi")) return "phi";
    if (name.includes("gemma")) return "gemma";
    if (name.includes("deepseek")) return "deepseek";
    return "generic";
  }

  it("comes from each library model's chatTemplate, the same as the old guess", () => {
    for (const model of MODEL_CATALOG) {
      expect(detectModelFamily(model.name)).toBe(oldGuess(model.name));
    }
  });

  it("reads chatTemplate, with no prompt for templates SHIELD lacks", () => {
    expect(promptFamilyOf({ chatTemplate: "qwen" })).toBe("qwen");
    expect(promptFamilyOf({ chatTemplate: "auto" })).toBeUndefined();
  });

  it("still guesses for a model outside the library, and hosted is generic", () => {
    expect(detectModelFamily("my-own-Mistral-7B.gguf")).toBe("mistral");
    expect(detectModelFamily("remote:openrouter/qwen/qwen3")).toBe("generic");
  });
});
