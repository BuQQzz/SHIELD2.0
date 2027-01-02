import { describe, it, expect } from "vitest";
import before from "./__fixtures__/catalog-before.json";
import { MODEL_CATALOG, getModelById, pickModelFile } from "./models";
import type { ModelFile, ModelMetadata } from "./models";
import {
  pickTier,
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
  it("loads every file it had before the profiles as before, on an 8 GB or unknown GPU", () => {
    expect(MODEL_CATALOG.map((m) => m.id)).toEqual(
      beforeVariants.map((m) => m.id)
    );
    for (const vramGB of [null, 8]) {
      for (const old of beforeVariants) {
        const model = getModelById(old.id)!;
        for (const oldFile of old.files) {
          const file = model.files.find((f) => f.name === oldFile.name)!;
          const resolved = resolveServerProfile(model, file, { vramGB });
          // Only Bonsai 2.5 sets min-p (its card's 0); everything else is unchanged
          const { minP, ...rest } = resolved;
          expect(minP).toBe(model.id === "bonsai-2.5-27b" ? 0 : undefined);
          const expected = oldLoad(old, oldFile);
          expect(rest).toEqual(expected);
          expect(args(rest)).toEqual(args(expected));
        }
      }
    }
  });

  it("gives Bonsai 2.5 its 12 GB settings, with MTP for the -mtp file", () => {
    const model = getModelById("bonsai-2.5-27b")!;
    const [mtp, plain] = model.files;
    expect(mtp!.name).toMatch(/-mtp\.gguf$/);
    const at12 = resolveServerProfile(model, mtp!, { vramGB: 12 });
    expect(at12.contextSize).toBe(65536);
    expect(at12.placement?.ubatchSize).toBe(1024);
    expect(at12.speculative).toEqual({
      type: "draft-mtp",
      draftMin: 0,
      draftMax: 3,
      pMin: 0,
    });
    // The plain file gets the bigger window but no MTP head to draft with
    const plainAt12 = resolveServerProfile(model, plain!, { vramGB: 16 });
    expect(plainAt12.contextSize).toBe(65536);
    expect(plainAt12.speculative).toBeUndefined();
    // On 8 GB the -mtp file drafts one token, with smaller buffers
    const mtpAt8 = resolveServerProfile(model, mtp!, { vramGB: 8 });
    expect(mtpAt8.contextSize).toBe(32768);
    expect(mtpAt8.placement?.ubatchSize).toBe(128);
    expect(mtpAt8.speculative).toEqual({
      type: "draft-mtp",
      draftMin: 0,
      draftMax: 1,
      pMin: 0,
      draftCacheType: "q4_0",
      alsoFromText: true,
    });
    // Downloads pick the -mtp file from 8 GB
    expect(pickModelFile(model.files, 12)?.name).toBe(mtp!.name);
    expect(pickModelFile(model.files, 8)?.name).toBe(mtp!.name);
    expect(pickModelFile(model.files, 6)?.name).toBe(plain!.name);
  });

  it("applies the most specific setting: file tier, file, variant tier, variant", () => {
    const placement = (ubatchSize: number) => ({
      allLayersOnGpu: true as const,
      ubatchSize,
    });
    const variant = {
      contextSize: 8192,
      serverPlacement: placement(256),
      tiers: [
        { minVramGB: 24, contextSize: 131072 },
        { minVramGB: 12, contextSize: 32768, serverPlacement: placement(512) },
      ],
    };
    const file = {
      tiers: [{ minVramGB: 16, serverPlacement: placement(2048) }],
    };
    const at = (vramGB: number | null) =>
      resolveServerProfile(variant, file, { vramGB });
    expect(at(null)).toMatchObject({
      contextSize: 8192,
      placement: placement(256),
    });
    expect(at(11)).toMatchObject({
      contextSize: 8192,
      placement: placement(256),
    });
    expect(at(12)).toMatchObject({
      contextSize: 32768,
      placement: placement(512),
    });
    expect(at(16)).toMatchObject({
      contextSize: 32768,
      placement: placement(2048),
    });
    expect(at(24)).toMatchObject({
      contextSize: 131072,
      placement: placement(2048),
    });
    expect(
      resolveServerProfile(variant, { contextSize: 4096 }, { vramGB: 24 })
        .contextSize
    ).toBe(4096);
  });

  it("picks the highest tier the GPU meets, and none for an unknown GPU", () => {
    const tiers = [{ minVramGB: 8 }, { minVramGB: 16 }, { minVramGB: 12 }];
    expect(pickTier(tiers, 12)).toEqual({ minVramGB: 12 });
    expect(pickTier(tiers, 100)).toEqual({ minVramGB: 16 });
    expect(pickTier(tiers, 6)).toBeUndefined();
    expect(pickTier(tiers, null)).toBeUndefined();
    expect(pickTier(undefined, 12)).toBeUndefined();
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
