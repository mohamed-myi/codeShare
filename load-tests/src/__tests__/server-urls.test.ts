import { describe, expect, it } from "vitest";
import { serverUrlFor } from "../lib/server-urls.js";

const base = { serverUrl: "http://a", stubUrl: "http://stub" };

describe("serverUrlFor", () => {
  it("uses the only server for every client", () => {
    expect([0, 1, 2].map((index) => serverUrlFor(base, index))).toEqual([
      "http://a",
      "http://a",
      "http://a",
    ]);
  });

  it("spreads clients round-robin across every instance", () => {
    const config = { ...base, serverUrls: ["http://a", "http://b"] };

    expect([0, 1, 2, 3].map((index) => serverUrlFor(config, index))).toEqual([
      "http://a",
      "http://b",
      "http://a",
      "http://b",
    ]);
  });

  it("falls back to serverUrl when the list is empty", () => {
    expect(serverUrlFor({ ...base, serverUrls: [] }, 1)).toBe("http://a");
  });
});
