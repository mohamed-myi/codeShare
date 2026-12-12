import { describe, expect, it } from "vitest";
import { clampPercent } from "../clampPercent.ts";

describe("clampPercent edge cases", () => {
  it("never returns negative zero", () => {
    expect(Object.is(clampPercent(-0), 0)).toBe(true);
    expect(Object.is(clampPercent(-0.4), 0)).toBe(true);
    expect(Object.is(clampPercent(Number.NaN), 0)).toBe(true);
    expect(Object.is(clampPercent(Number.NEGATIVE_INFINITY), 0)).toBe(true);
  });

  it("rounds halves up at the boundaries", () => {
    expect(clampPercent(0.5)).toBe(1);
    expect(clampPercent(99.5)).toBe(100);
    expect(clampPercent(49.5)).toBe(50);
  });
});
