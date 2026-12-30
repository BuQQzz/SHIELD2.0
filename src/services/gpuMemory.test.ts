import { describe, it, expect } from "vitest";
import { parseHelperAnswer } from "./gpuMemory.js";

describe("parseHelperAnswer", () => {
  it("finds the answer among other output", () => {
    expect(
      parseHelperAnswer(
        '[node-llama-cpp] a warning\n\nSHIELD_GPU {"total":8589934592}\n'
      )
    ).toEqual({ total: 8589934592 });
  });

  it("is null when there is no GPU", () => {
    expect(parseHelperAnswer('SHIELD_GPU {"total":null}\n').total).toBeNull();
  });

  it("throws rather than report a GPU of no or unknown size", () => {
    expect(() => parseHelperAnswer("")).toThrow(/no answer/);
    expect(() => parseHelperAnswer('SHIELD_GPU {"total":0}')).toThrow();
    expect(() => parseHelperAnswer("SHIELD_GPU {}")).toThrow();
  });
});
