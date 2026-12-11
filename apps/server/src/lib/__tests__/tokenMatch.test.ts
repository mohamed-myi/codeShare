import { describe, expect, it } from "vitest";
import { hexTokensMatch } from "../tokenMatch.js";

const TOKEN = "0123456789abcdef0123456789abcdef";

describe("hexTokensMatch", () => {
  it("matches the same token", () => {
    expect(hexTokensMatch(TOKEN, TOKEN)).toBe(true);
  });

  it.each([
    ["a different token", "f".repeat(32)],
    ["a shorter token", TOKEN.slice(0, 30)],
    ["the token with junk after it", `${TOKEN}zz`],
    ["a token with a non-hex character", `${TOKEN.slice(0, 31)}z`],
    ["an empty token", ""],
  ])("rejects %s", (_label, presented) => {
    expect(hexTokensMatch(TOKEN, presented)).toBe(false);
  });

  it("rejects everything when the expected token is empty", () => {
    expect(hexTokensMatch("", "")).toBe(false);
  });
});
