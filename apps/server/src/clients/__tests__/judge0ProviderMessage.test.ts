import { describe, expect, it } from "vitest";
import { judge0HttpErrorType, readProviderMessage } from "../Judge0Client.js";

describe("readProviderMessage", () => {
  it("leaves the body as is when no API key is set", async () => {
    await expect(readProviderMessage(new Response("plain body"), "")).resolves.toBe("plain body");
  });

  it("replaces a line break with a space", async () => {
    const message = await readProviderMessage(new Response("key=abc\ndef"), "abcdef");
    expect(message).toBe("key=abc def");
  });

  it("cuts after removing line breaks, so the result is at most 200 characters", async () => {
    const message = await readProviderMessage(
      new Response(`${"\n".repeat(50)}${"y".repeat(300)}`),
      "k",
    );
    expect(message).toHaveLength(200);
    expect(message).not.toMatch(/[\r\n]/);
  });

  it("returns an empty string for an empty body", async () => {
    await expect(readProviderMessage(new Response(""), "k")).resolves.toBe("");
  });
});

describe("judge0HttpErrorType", () => {
  it.each([
    [400, "http_error"],
    [401, "auth_rejected"],
    [403, "auth_rejected"],
    [429, "rate_limited"],
    [503, "http_error"],
  ])("%i -> %s", (status, type) => {
    expect(judge0HttpErrorType(status)).toBe(type);
  });
});
