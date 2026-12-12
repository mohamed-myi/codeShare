import { describe, expect, it } from "vitest";
import { clampPercent } from "../clampPercent.ts";

describe("clampPercent", () => {
  it("returns integers inside the range unchanged", () => {
    expect(clampPercent(0)).toBe(0);
    expect(clampPercent(42)).toBe(42);
    expect(clampPercent(100)).toBe(100);
  });

  it("rounds to the nearest integer", () => {
    expect(clampPercent(12.3)).toBe(12);
    expect(clampPercent(12.7)).toBe(13);
    expect(clampPercent(99.2)).toBe(99);
    expect(clampPercent(0.4) + 0).toBe(0);
    expect(clampPercent(0.6)).toBe(1);
  });

  it("limits values above 100 to 100", () => {
    expect(clampPercent(101)).toBe(100);
    expect(clampPercent(100.4)).toBe(100);
    expect(clampPercent(250.9)).toBe(100);
    expect(clampPercent(Number.POSITIVE_INFINITY)).toBe(100);
  });

  it("limits values below 0 to 0", () => {
    expect(clampPercent(-1) + 0).toBe(0);
    expect(clampPercent(-0.4) + 0).toBe(0);
    expect(clampPercent(-37.8) + 0).toBe(0);
    expect(clampPercent(Number.NEGATIVE_INFINITY) + 0).toBe(0);
  });

  it("returns 0 for NaN", () => {
    expect(clampPercent(Number.NaN) + 0).toBe(0);
  });

  it("always returns an integer between 0 and 100", () => {
    for (const value of [-1e9, -3.3, 0, 0.49, 33.33, 66.67, 99.99, 1e9]) {
      const result = clampPercent(value);
      expect(Number.isInteger(result)).toBe(true);
      expect(result).toBeGreaterThanOrEqual(0);
      expect(result).toBeLessThanOrEqual(100);
    }
  });
});
