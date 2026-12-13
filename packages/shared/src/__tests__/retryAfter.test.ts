import { describe, expect, it } from "vitest";
import * as shared from "../index.js";
import { formatRetryAfter } from "../retryAfter.js";

describe("formatRetryAfter", () => {
  it.each([
    [1, "Try again in 1 minute."],
    [60, "Try again in 1 minute."],
    [61, "Try again in 2 minutes."],
    [120, "Try again in 2 minutes."],
    [948, "Try again in 16 minutes."],
    [3600, "Try again in 60 minutes."],
  ])("formats %i s as %s", (seconds, expected) => {
    expect(formatRetryAfter(seconds)).toBe(expected);
  });

  it("rounds a fractional wait up to the next whole minute", () => {
    expect(formatRetryAfter(0.5)).toBe("Try again in 1 minute.");
    expect(formatRetryAfter(60.2)).toBe("Try again in 2 minutes.");
  });

  it.each([
    [0],
    [-5],
    [Number.NaN],
    [Number.POSITIVE_INFINITY],
    [Number.NEGATIVE_INFINITY],
  ])("treats %s s as 1 minute", (seconds) => {
    expect(formatRetryAfter(seconds)).toBe("Try again in 1 minute.");
  });

  it("never shows a count of seconds", () => {
    for (const seconds of [1, 17, 42, 59, 61, 948, 3599, 3600, 7200]) {
      const text = formatRetryAfter(seconds);
      expect(text).toMatch(/^Try again in [1-9]\d* minutes?\.$/);
      expect(text).not.toMatch(/\d+s\b|second/);
    }
  });

  it("is exported from the package entry point", () => {
    expect(shared.formatRetryAfter).toBe(formatRetryAfter);
  });
});
