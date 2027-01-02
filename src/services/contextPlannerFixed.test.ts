import { describe, it, expect, vi } from "vitest";

const GB = 1024 ** 3;

// A model whose 16-bit cache takes 5.5 GB at 32k, as one 3B model's did
vi.mock("./gpuMemory.js", () => ({
  sizeModel: async (_path: string, contextSizes: number[]) => ({
    trainContextSize: 524288,
    totalLayers: 45,
    modelSize: 3.5 * GB,
    sizes: contextSizes.map((contextSize) => ({
      contextSize,
      gpuVram: (contextSize / 32768) * 5.5 * GB,
    })),
  }),
}));

const { planServerContext } = await import("./contextPlanner.js");
const plan = (allLayersOnGpu: boolean) =>
  planServerContext("m.gguf", 8 * GB, 32768, allLayersOnGpu);

describe("planServerContext", () => {
  it("recommends the measured size of a file with a fixed placement", async () => {
    const { recommended, options } = await plan(true);
    expect(recommended).toBe(32768);
    // Larger sizes, which were not measured, are still held to the share
    expect(options.at(-1)!.contextSize).toBe(32768);
  });

  it("holds a model placed by --fit to its share of the GPU", async () => {
    const { recommended } = await plan(false);
    expect(recommended).toBe(16384);
  });
});
