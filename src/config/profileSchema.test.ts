import { describe, it, expect } from "vitest";
import bundled from "../../profiles/models.json";
import before from "./__fixtures__/catalog-before.json";
import { MODEL_FAMILIES, DEFAULT_MODEL_ID, CATALOG_VERSION } from "./models";
import { checkProfileCatalog, PROFILE_SCHEMA_VERSION } from "./profileSchema";

/** A deep copy without the notes fields, which only explain values */
function withoutNotes(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutNotes);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => key !== "notes")
        .map(([key, v]) => [key, withoutNotes(v)])
    );
  }
  return value;
}

const copy = () => JSON.parse(JSON.stringify(bundled));

describe("profiles/models.json", () => {
  it("passes its own check", () => {
    const result = checkProfileCatalog(bundled);
    expect(result.ok ? [] : result.errors).toEqual([]);
    expect(bundled.schemaVersion).toBe(PROFILE_SCHEMA_VERSION);
    expect(CATALOG_VERSION).toBe(bundled.catalogVersion);
  });

  it("has changed from the catalog it had in TypeScript only by the listed additions", () => {
    // Each change since the move to JSON (2026-12-14), undone here, so any
    // other edit to an existing model shows up as a failure to look at
    const MTP = "Ternary-Bonsai-2.5-27B-PTQ1_0-mtp.gguf";
    const undo = withoutNotes(MODEL_FAMILIES) as typeof before.families;
    for (const variant of undo.flatMap((f) => f.variants)) {
      if (variant.id !== "bonsai-2.5-27b") continue;
      const v = variant as Record<string, unknown> & typeof variant;
      delete v.sampling;
      delete v.tiers;
      v.description = before.families[2]!.variants[0]!.description;
      v.files = v.files.filter((file) => file.name !== MTP);
      v.uri = before.families[2]!.variants[0]!.uri;
      v.size = before.families[2]!.variants[0]!.size;
    }
    expect(DEFAULT_MODEL_ID).toBe(before.defaultModelId);
    expect(undo).toEqual(before.families);
  });
});

describe("checkProfileCatalog", () => {
  it("refuses a schema version this build does not read", () => {
    const file = { ...copy(), schemaVersion: 2 };
    const result = checkProfileCatalog(file);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors[0]).toMatch(/schemaVersion 2/);
    expect(checkProfileCatalog(null).ok).toBe(false);
  });

  it("refuses unknown fields anywhere, so a profile cannot pass raw flags", () => {
    const file = copy();
    file.families[0].variants[0].files[0].serverArgs = ["--rpc", "x"];
    const result = checkProfileCatalog(file);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors).toEqual([
        'families[0].variants[0].files[0]: unknown field "serverArgs"',
      ]);
    }
  });

  it("checks types and ranges", () => {
    const file = copy();
    file.families[0].variants[0].contextSize = "32k";
    file.families[0].variants[0].presencePenalty = 9;
    file.families[0].variants[0].runtime = "remote";
    file.families[0].variants[0].files[0].name = "../../evil.gguf";
    file.families[0].variants[0].files[0].hfRepo = "../owner/repo";
    file.families[1].variants[0].files[0].aliases = ["sub/dir.gguf"];
    const result = checkProfileCatalog(file);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const at = "families[0].variants[0]";
      expect(result.errors).toEqual(
        expect.arrayContaining([
          `${at}.contextSize: must be a number`,
          `${at}.presencePenalty: must be from -2 to 2`,
          `${at}.runtime: must be one of llama-server, prism-llama-server`,
          `${at}.files[0].name: "../../evil.gguf" is not in the expected form`,
          `${at}.files[0].hfRepo: "../owner/repo" is not in the expected form`,
          `families[1].variants[0].files[0].aliases[0]: "sub/dir.gguf" is not in the expected form`,
        ])
      );
    }
  });

  it("refuses missing fields, empty file lists and a placement that is not all-on-GPU", () => {
    const file = copy();
    delete file.families[0].variants[0].hardware;
    file.families[0].variants[1].files = [];
    file.families[2].variants[0].serverPlacement.allLayersOnGpu = false;
    const result = checkProfileCatalog(file);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors).toEqual(
        expect.arrayContaining([
          "families[0].variants[0].hardware: is missing",
          "families[0].variants[1].files: needs at least 1 item(s)",
          "families[2].variants[0].serverPlacement.allLayersOnGpu: must be true",
        ])
      );
    }
  });

  it("refuses duplicate ids and a default that is not in the list", () => {
    const file = copy();
    file.families[1].variants[0].id = file.families[0].variants[0].id;
    file.defaultModelId = "no-such-model";
    const result = checkProfileCatalog(file);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors).toEqual(
        expect.arrayContaining([
          'variant id "qwen3-coder-30b" is used twice',
          'defaultModelId "no-such-model" is not a variant',
        ])
      );
    }
  });

  it("checks tiers, speculative decoding, min-p and the tool temperature cap", () => {
    const file = copy();
    const variant = file.families[1].variants[0];
    variant.toolTemperatureCap = 3;
    variant.sampling = { minP: -0.1 };
    variant.tiers = [
      { minVramGB: 12, speculative: { type: "eagle" } },
      { minVramGB: 16, serverArgs: "--n-gpu-layers 0" },
    ];
    variant.files[0].speculative = { type: "draft-mtp", draftMax: 99 };
    const at = "families[1].variants[0]";
    const result = checkProfileCatalog(file);
    expect(result.ok ? [] : result.errors).toEqual(
      expect.arrayContaining([
        `${at}.toolTemperatureCap: must be from 0 to 2`,
        `${at}.sampling.minP: must be from 0 to 1`,
        `${at}.tiers[0].speculative.type: must be one of ngram-mod, draft-mtp, none`,
        `${at}.tiers[1]: unknown field "serverArgs"`,
        `${at}.files[0].speculative.draftMax: must be from 1 to 16`,
      ])
    );
  });

  it("accepts a new family and provider without a code change", () => {
    const file = copy();
    file.families.push({
      id: "newfam",
      name: "New",
      provider: "Someone New",
      description: "A family the app has never seen.",
      variants: [
        {
          ...file.families[1].variants[0],
          id: "newfam-1b",
          provider: "Someone New",
        },
      ],
    });
    expect(checkProfileCatalog(file).ok).toBe(true);
  });
});
