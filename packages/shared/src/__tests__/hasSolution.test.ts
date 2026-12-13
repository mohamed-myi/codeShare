import { describe, expect, it } from "vitest";
import { hasSolutionSchema } from "../validation.js";

// d01-solution-privacy: a client reads hasSolution through this schema (R-1, AC-XD1d).

describe("hasSolutionSchema", () => {
  it.each([true, false])("keeps the boolean %s", (value) => {
    expect(hasSolutionSchema.parse(value)).toBe(value);
  });

  it.each([["true"], [1], [null], [undefined], [{}]])("counts %j as false", (value) => {
    expect(hasSolutionSchema.parse(value)).toBe(false);
  });
});
