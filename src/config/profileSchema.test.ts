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

  it("gives the app exactly the catalog it had in TypeScript", () => {
    expect(DEFAULT_MODEL_ID).toBe(before.defaultModelId);
    expect(withoutNotes(MODEL_FAMILIES)).toEqual(before.families);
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
