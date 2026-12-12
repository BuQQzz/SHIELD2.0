import { describe, expect, it } from "vitest";
import { shouldRetryLoad } from "./loadRetry";

describe("shouldRetryLoad", () => {
  it("reloads the page when the network changed mid-load", () => {
    expect(shouldRetryLoad(-21, true, 0)).toBe(true);
    expect(shouldRetryLoad(-106, true, 2)).toBe(true);
  });

  it("gives up after three tries", () => {
    expect(shouldRetryLoad(-21, true, 3)).toBe(false);
  });

  it("ignores subframes and errors a reload can't fix", () => {
    expect(shouldRetryLoad(-21, false, 0)).toBe(false);
    expect(shouldRetryLoad(-6, true, 0)).toBe(false); // file not found
    expect(shouldRetryLoad(-3, true, 0)).toBe(false); // aborted
  });
});
