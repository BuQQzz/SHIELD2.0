import { describe, expect, it } from "vitest";
import { findBetterFile } from "./betterFile";
import { getModelById } from "./models";

const bonsai = getModelById("bonsai-2.5-27b")!;
const qwen = getModelById("qwen3.8-27b")!;
const MTP = "Ternary-Bonsai-2.5-27B-PTQ1_0-mtp.gguf";
const PLAIN = "Ternary-Bonsai-2.5-27B-PTQ1_0.gguf";
const pc = (vramGB: number | null) => ({ vramGB, ramGB: 32 });

describe("findBetterFile", () => {
  it("offers the faster file to someone with only the plain one", () => {
    for (const vram of [8, 12]) {
      const better = findBetterFile(bonsai, [PLAIN], pc(vram));
      expect(better?.file.name).toBe(MTP);
      expect(better?.faster).toBe(true);
    }
  });

  it("offers nothing when the file for this GPU is installed", () => {
    expect(findBetterFile(bonsai, [MTP, PLAIN], pc(8))).toBeUndefined();
    expect(findBetterFile(bonsai, [MTP], pc(8))).toBeUndefined();
  });

  it("offers nothing on a GPU too small for the faster file, or unknown", () => {
    expect(findBetterFile(bonsai, [PLAIN], pc(6))).toBeUndefined();
    expect(findBetterFile(bonsai, [PLAIN], pc(null))).toBeUndefined();
    expect(findBetterFile(bonsai, [PLAIN], null)).toBeUndefined();
  });

  it("offers nothing for a model that is not installed", () => {
    expect(findBetterFile(bonsai, [], pc(8))).toBeUndefined();
  });

  it("does not call a better quantization faster", () => {
    const better = findBetterFile(
      qwen,
      ["Qwen3.8-27B-UD-IQ3_XXS.gguf"],
      pc(24)
    );
    expect(better?.file.name).toBe("Qwen3.8-27B-UD-Q4_K_M.gguf");
    expect(better?.faster).toBe(false);
  });
});
