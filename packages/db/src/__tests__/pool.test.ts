import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_POOL_MAX, parsePoolMax } from "../lib/poolConfig.js";

const mocks = vi.hoisted(() => ({
  poolOptions: vi.fn(),
  logError: vi.fn(),
}));

vi.mock("pg", () => ({
  default: {
    Pool: class {
      constructor(options: unknown) {
        mocks.poolOptions(options);
      }
      on(): void {}
    },
  },
}));

vi.mock("../logger.js", () => ({
  createDbLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: mocks.logError }),
}));

describe("parsePoolMax", () => {
  it("accepts a positive integer", () => {
    expect(parsePoolMax("25")).toEqual({ ok: true, value: 25 });
    expect(parsePoolMax(" 4 ")).toEqual({ ok: true, value: 4 });
  });

  it("defaults to 10 when missing or empty", () => {
    expect(DEFAULT_POOL_MAX).toBe(10);
    expect(parsePoolMax(undefined)).toEqual({ ok: true, value: 10 });
    expect(parsePoolMax("")).toEqual({ ok: true, value: 10 });
  });

  it.each([
    "0",
    "-1",
    "1.5",
    "abc",
    "10abc",
    "1e3",
    "99999999999999999999",
  ])("rejects %s", (raw) => {
    expect(parsePoolMax(raw).ok).toBe(false);
  });
});

describe("pool", () => {
  beforeEach(() => {
    vi.resetModules();
    mocks.poolOptions.mockReset();
    mocks.logError.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("creates the pool with PG_POOL_MAX connections", async () => {
    vi.stubEnv("PG_POOL_MAX", "25");

    await import("../pool.js");

    expect(mocks.poolOptions).toHaveBeenCalledWith(expect.objectContaining({ max: 25 }));
  });

  it("uses 10 connections when PG_POOL_MAX is missing", async () => {
    vi.stubEnv("PG_POOL_MAX", undefined);

    await import("../pool.js");

    expect(mocks.poolOptions).toHaveBeenCalledWith(expect.objectContaining({ max: 10 }));
  });

  it("logs and exits when PG_POOL_MAX is invalid", async () => {
    vi.stubEnv("PG_POOL_MAX", "abc");
    const exit = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit called");
    });

    await expect(import("../pool.js")).rejects.toThrow("process.exit called");

    expect(exit).toHaveBeenCalledWith(1);
    expect(mocks.logError).toHaveBeenCalledWith(
      "db_pool_config_rejected",
      expect.objectContaining({ invalid_fields: ["PG_POOL_MAX"] }),
    );
    expect(mocks.poolOptions).not.toHaveBeenCalled();
  });
});
