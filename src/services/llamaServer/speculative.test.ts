// @vitest-environment node
import { describe, it, expect } from "vitest";
import { buildServerArgs, resolveSpeculative, speculativeArgs } from "./launch";

describe("speculative decoding arguments", () => {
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

  it("saves GPU memory and drafts from the text too when the profile says so", () => {
    const args = speculativeArgs({
      type: "draft-mtp",
      draftMax: 1,
      draftCacheType: "q4_0",
      alsoFromText: true,
    });
    const at = (flag: string) => args[args.indexOf(flag) + 1];
    expect(at("--spec-type")).toBe("draft-mtp,ngram-mod");
    expect(at("--spec-draft-n-max")).toBe("1");
    expect(at("--spec-draft-type-k")).toBe("q4_0");
    expect(at("--spec-draft-type-v")).toBe("q4_0");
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
