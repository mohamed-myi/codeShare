import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../config.js";

const originalEnv = process.env;

function setEnv(overrides: Record<string, string | undefined> = {}) {
  const nextEnv: NodeJS.ProcessEnv = {
    ...originalEnv,
    DATABASE_URL: "https://db.example.com/codeshare",
    JUDGE0_API_URL: "https://judge0-ce.p.rapidapi.com",
    JUDGE0_API_KEY: "judge0-key",
    JUDGE0_DAILY_LIMIT: "100",
    GROQ_MODEL: "llama-3.3-70b-versatile",
    GROQ_API_URL: "https://api.groq.com/openai/v1/chat/completions",
    LEETCODE_GRAPHQL_URL: "https://leetcode.com/graphql",
    PORT: "3001",
    NODE_ENV: "test",
    CORS_ORIGIN: "http://localhost:5173",
    ALLOWED_ORIGINS: "http://localhost:5173",
    LOG_LEVEL: "info",
    RATE_LIMIT_ROOM_CREATE: "10",
    RATE_LIMIT_WS_CONNECT: "20",
    RATE_LIMIT_JOIN: "30",
    RATE_LIMIT_IMPORT: "10",
    RATE_LIMIT_ACCESS_LOGIN: "10",
    STATE_STORE: "memory",
    REDIS_URL: undefined,
    REDIS_KEY_PREFIX: undefined,
    REDIS_CONNECT_TIMEOUT_MS: "1000",
    STATIC_ASSET_DIR: undefined,
    TRUSTED_PROXY_IPS: "127.0.0.1,::1",
    ENABLE_PRIVATE_ACCESS: "false",
    ACCESS_SESSION_SECRET: undefined,
    ACCESS_SESSION_TTL_DAYS: "30",
    ACCESS_COOKIE_NAME: "codeshare_access",
    ENABLE_PROBLEM_IMPORT: "false",
    ENABLE_LLM_HINT_FALLBACK: "false",
    ENABLE_IMPORTED_PROBLEM_HINTS: "false",
    MAX_SOCKET_EVENT_BYTES: "16384",
    MAX_CODE_BYTES: "65536",
    MAX_YJS_MESSAGE_BYTES: "32768",
    MAX_YJS_DOC_BYTES: "65536",
    MAX_LLM_CALLS_PER_ROOM: "15",
    MAX_LLM_PROMPT_CHARS: "12000",
    MAX_LLM_HINT_CHARS: "1500",
    ROOM_IDLE_TTL_MS: "1800000",
    ROOM_SWEEP_INTERVAL_MS: "60000",
    ROOM_GRACE_PERIOD_MS: "300000",
    ROOM_HINT_CONSENT_MS: "30000",
    ROOM_HINT_COOLDOWN_MS: "5000",
    ROOM_MAX_SUBMISSIONS: "20",
    ROOM_MAX_IMPORTS: "3",
    ROOM_MAX_CUSTOM_TEST_CASES: "10",
    IMPORTS_DAILY_LIMIT: "50",
    JUDGE0_REQUEST_TIMEOUT_MS: "30000",
    JUDGE0_MAX_IN_FLIGHT: "4",
    JUDGE0_MAX_QUEUE: "20",
    IMPORT_MAX_IN_FLIGHT: "2",
    IMPORT_MAX_QUEUE: "10",
    LLM_MAX_IN_FLIGHT: "2",
    LLM_MAX_QUEUE: "10",
    GROQ_MAX_TOKENS: "512",
    GROQ_TEMPERATURE: "0.6",
    GROQ_REQUEST_TIMEOUT_MS: "15000",
    LEETCODE_REQUEST_TIMEOUT_MS: "10000",
  };

  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) {
      delete nextEnv[key];
      continue;
    }
    nextEnv[key] = value;
  }

  process.env = nextEnv;
}

describe("loadConfig", () => {
  afterEach(() => {
    process.env = originalEnv;
    vi.restoreAllMocks();
  });

  it("allows GROQ_API_KEY to be omitted", () => {
    setEnv({ GROQ_API_KEY: undefined });

    const config = loadConfig();

    expect(config.GROQ_API_KEY).toBeUndefined();
    expect(config.GROQ_MODEL).toBe("llama-3.3-70b-versatile");
    expect(config.GROQ_API_URL).toBe("https://api.groq.com/openai/v1/chat/completions");
    expect(config.LEETCODE_GRAPHQL_URL).toBe("https://leetcode.com/graphql");
    expect(config.ALLOWED_ORIGINS).toEqual(["http://localhost:5173"]);
    expect(config.ENABLE_PROBLEM_IMPORT).toBe(false);
    expect(config.ENABLE_LLM_HINT_FALLBACK).toBe(false);
    expect(config.ENABLE_IMPORTED_PROBLEM_HINTS).toBe(false);
    expect(config.ENABLE_PRIVATE_ACCESS).toBe(false);
    expect(config.ACCESS_SESSION_TTL_DAYS).toBe(30);
    expect(config.ACCESS_COOKIE_NAME).toBe("codeshare_access");
    expect(config.STATE_STORE).toBe("memory");
    expect(config.REDIS_URL).toBeUndefined();
    expect(config.REDIS_KEY_PREFIX).toBe("codeshare:");
    expect(config.REDIS_CONNECT_TIMEOUT_MS).toBe(1_000);
    expect(config.STATIC_ASSET_DIR).toBeUndefined();
    expect(config.ROOM_IDLE_TTL_MS).toBe(1_800_000);
    expect(config.ROOM_SWEEP_INTERVAL_MS).toBe(60_000);
    expect(config.JUDGE0_MAX_IN_FLIGHT).toBe(4);
    expect(config.JUDGE0_MAX_QUEUE).toBe(20);
    expect(config.IMPORT_MAX_IN_FLIGHT).toBe(2);
    expect(config.IMPORT_MAX_QUEUE).toBe(10);
    expect(config.LLM_MAX_IN_FLIGHT).toBe(2);
    expect(config.LLM_MAX_QUEUE).toBe(10);
    expect(config.ROOM_GRACE_PERIOD_MS).toBe(300_000);
    expect(config.ROOM_HINT_CONSENT_MS).toBe(30_000);
    expect(config.ROOM_HINT_COOLDOWN_MS).toBe(5_000);
    expect(config.ROOM_MAX_SUBMISSIONS).toBe(20);
    expect(config.ROOM_MAX_IMPORTS).toBe(3);
    expect(config.ROOM_MAX_CUSTOM_TEST_CASES).toBe(10);
    expect(config.IMPORTS_DAILY_LIMIT).toBe(50);
  });

  it("still fails when required non-Groq variables are missing", () => {
    setEnv({ JUDGE0_API_KEY: undefined });

    const stderrWrites: string[] = [];
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(((
      chunk: string | Uint8Array,
    ) => {
      stderrWrites.push(String(chunk));
      return true;
    }) as typeof process.stderr.write);
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`process.exit:${code}`);
    }) as never);

    expect(() => loadConfig()).toThrow("process.exit:1");
    expect(exitSpy).toHaveBeenCalledWith(1);
    const logEntry = JSON.parse(stderrWrites.join("").trim()) as Record<string, unknown>;
    expect(stderrSpy).toHaveBeenCalled();
    expect(logEntry.event).toBe("bootstrap_validation_failed");
    expect(logEntry.service).toBe("codeshare-server");
    expect(logEntry.invalid_fields).toContain("JUDGE0_API_KEY");
  });

  it("marks the startup failure with severity ERROR in production", () => {
    setEnv({ NODE_ENV: "production", JUDGE0_API_KEY: undefined });

    const stderrWrites: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation(((chunk: string | Uint8Array) => {
      stderrWrites.push(String(chunk));
      return true;
    }) as typeof process.stderr.write);
    vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`process.exit:${code}`);
    }) as never);

    expect(() => loadConfig()).toThrow("process.exit:1");
    const logEntry = JSON.parse(stderrWrites.join("").trim()) as Record<string, unknown>;
    expect(logEntry.event).toBe("bootstrap_validation_failed");
    expect(logEntry.severity).toBe("ERROR");
  });

  it("rejects empty JUDGE0_API_KEY", () => {
    setEnv({ JUDGE0_API_KEY: "" });

    const stderrWrites: string[] = [];
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(((
      chunk: string | Uint8Array,
    ) => {
      stderrWrites.push(String(chunk));
      return true;
    }) as typeof process.stderr.write);
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`process.exit:${code}`);
    }) as never);

    expect(() => loadConfig()).toThrow("process.exit:1");
    expect(exitSpy).toHaveBeenCalledWith(1);
    const logEntry = JSON.parse(stderrWrites.join("").trim()) as Record<string, unknown>;
    expect(stderrSpy).toHaveBeenCalled();
    expect(logEntry.event).toBe("bootstrap_validation_failed");
    expect(logEntry.invalid_fields).toContain("JUDGE0_API_KEY");
  });

  it("parses stricter security settings", () => {
    setEnv({
      ALLOWED_ORIGINS: "https://codeshare.example,https://app.codeshare.example",
      ENABLE_PROBLEM_IMPORT: "true",
      ENABLE_LLM_HINT_FALLBACK: "true",
      ENABLE_IMPORTED_PROBLEM_HINTS: "true",
      ENABLE_PRIVATE_ACCESS: "true",
      ACCESS_SESSION_SECRET: "private-access-secret",
      ACCESS_SESSION_TTL_DAYS: "14",
      ACCESS_COOKIE_NAME: "codeshare_private",
      STATIC_ASSET_DIR: "/srv/codeshare/client",
      TRUSTED_PROXY_IPS: "10.0.0.1,10.0.0.2",
      GROQ_API_URL: "http://127.0.0.1:4100/openai/v1/chat/completions",
      LEETCODE_GRAPHQL_URL: "http://127.0.0.1:4100/graphql",
      ROOM_GRACE_PERIOD_MS: "1500",
      ROOM_HINT_CONSENT_MS: "2000",
      ROOM_HINT_COOLDOWN_MS: "1200",
      ROOM_MAX_SUBMISSIONS: "4",
      ROOM_MAX_IMPORTS: "2",
      ROOM_MAX_CUSTOM_TEST_CASES: "3",
      IMPORTS_DAILY_LIMIT: "8",
    });

    const config = loadConfig();

    expect(config.ALLOWED_ORIGINS).toEqual([
      "https://codeshare.example",
      "https://app.codeshare.example",
    ]);
    expect(config.ENABLE_PROBLEM_IMPORT).toBe(true);
    expect(config.ENABLE_LLM_HINT_FALLBACK).toBe(true);
    expect(config.ENABLE_IMPORTED_PROBLEM_HINTS).toBe(true);
    expect(config.ENABLE_PRIVATE_ACCESS).toBe(true);
    expect(config.ACCESS_SESSION_SECRET).toBe("private-access-secret");
    expect(config.ACCESS_SESSION_TTL_DAYS).toBe(14);
    expect(config.ACCESS_COOKIE_NAME).toBe("codeshare_private");
    expect(config.STATIC_ASSET_DIR).toBe("/srv/codeshare/client");
    expect(config.TRUSTED_PROXY_IPS).toEqual(["10.0.0.1", "10.0.0.2"]);
    expect(config.GROQ_API_URL).toBe("http://127.0.0.1:4100/openai/v1/chat/completions");
    expect(config.LEETCODE_GRAPHQL_URL).toBe("http://127.0.0.1:4100/graphql");
    expect(config.ROOM_GRACE_PERIOD_MS).toBe(1_500);
    expect(config.ROOM_HINT_CONSENT_MS).toBe(2_000);
    expect(config.ROOM_HINT_COOLDOWN_MS).toBe(1_200);
    expect(config.ROOM_MAX_SUBMISSIONS).toBe(4);
    expect(config.ROOM_MAX_IMPORTS).toBe(2);
    expect(config.ROOM_MAX_CUSTOM_TEST_CASES).toBe(3);
    expect(config.IMPORTS_DAILY_LIMIT).toBe(8);
  });

  it("defaults the interviewer room and IP limits", () => {
    setEnv();

    const config = loadConfig();

    expect(config.INTERVIEWER_MAX_SCORECARDS_PER_ROOM).toBe(3);
    expect(config.RATE_LIMIT_INTERVIEWER_MESSAGE).toBe(30);
    expect(config.RATE_LIMIT_INTERVIEWER_TOGGLE).toBe(10);
  });

  it("parses custom interviewer limits", () => {
    setEnv({
      INTERVIEWER_MAX_SCORECARDS_PER_ROOM: "5",
      RATE_LIMIT_INTERVIEWER_MESSAGE: "12",
      RATE_LIMIT_INTERVIEWER_TOGGLE: "4",
    });

    const config = loadConfig();

    expect(config.INTERVIEWER_MAX_SCORECARDS_PER_ROOM).toBe(5);
    expect(config.RATE_LIMIT_INTERVIEWER_MESSAGE).toBe(12);
    expect(config.RATE_LIMIT_INTERVIEWER_TOGGLE).toBe(4);
  });

  it("allows production origins to be empty for same-origin Cloud Run deployments", () => {
    setEnv({
      NODE_ENV: "production",
      ALLOWED_ORIGINS: " , ",
      JUDGE0_API_KEY: "super-secret-key",
    });

    const config = loadConfig();

    expect(config.NODE_ENV).toBe("production");
    expect(config.ALLOWED_ORIGINS).toEqual([]);
  });

  it("rejects private access when the session secret is missing", () => {
    setEnv({
      ENABLE_PRIVATE_ACCESS: "true",
      ACCESS_SESSION_SECRET: undefined,
    });

    const stderrWrites: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation(((chunk: string | Uint8Array) => {
      stderrWrites.push(String(chunk));
      return true;
    }) as typeof process.stderr.write);
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`process.exit:${code}`);
    }) as never);

    expect(() => loadConfig()).toThrow("process.exit:1");
    expect(exitSpy).toHaveBeenCalledWith(1);
    const logEntry = JSON.parse(stderrWrites.join("").trim()) as Record<string, unknown>;
    expect(logEntry.event).toBe("bootstrap_configuration_rejected");
    expect(logEntry.invalid_fields).toEqual(["ACCESS_SESSION_SECRET"]);
  });

  it("leaves METRICS_AUTH_TOKEN unset when it is missing or empty", () => {
    setEnv({ METRICS_AUTH_TOKEN: undefined });
    expect(loadConfig().METRICS_AUTH_TOKEN).toBeUndefined();

    setEnv({ METRICS_AUTH_TOKEN: "  " });
    expect(loadConfig().METRICS_AUTH_TOKEN).toBeUndefined();
  });

  it("accepts a METRICS_AUTH_TOKEN of 32 characters", () => {
    const token = "a".repeat(32);
    setEnv({ METRICS_AUTH_TOKEN: token });

    expect(loadConfig().METRICS_AUTH_TOKEN).toBe(token);
  });

  it.each([
    ["shorter than 32 characters", "s".repeat(31)],
    ["containing a space", `${"s".repeat(20)} ${"s".repeat(20)}`],
  ])("rejects a METRICS_AUTH_TOKEN %s without logging it", (_label, token) => {
    setEnv({ METRICS_AUTH_TOKEN: token });

    const stderrWrites: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation(((chunk: string | Uint8Array) => {
      stderrWrites.push(String(chunk));
      return true;
    }) as typeof process.stderr.write);
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`process.exit:${code}`);
    }) as never);

    expect(() => loadConfig()).toThrow("process.exit:1");
    expect(exitSpy).toHaveBeenCalledWith(1);
    const output = stderrWrites.join("");
    const logEntry = JSON.parse(output.trim()) as Record<string, unknown>;
    expect(logEntry.event).toBe("bootstrap_validation_failed");
    expect(logEntry.invalid_fields).toEqual(["METRICS_AUTH_TOKEN"]);
    expect(output).not.toContain(token);
    expect(output).not.toContain("s".repeat(20));
  });

  function captureBootstrapExit(): { lastLogEntry(): Record<string, unknown> } {
    const stderrWrites: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation(((chunk: string | Uint8Array) => {
      stderrWrites.push(String(chunk));
      return true;
    }) as typeof process.stderr.write);
    vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`process.exit:${code}`);
    }) as never);
    return {
      lastLogEntry: () => JSON.parse(stderrWrites.join("").trim()) as Record<string, unknown>,
    };
  }

  it("rejects the Redis state store when REDIS_URL is missing", () => {
    setEnv({
      STATE_STORE: "redis",
      REDIS_URL: undefined,
    });
    const bootstrap = captureBootstrapExit();

    expect(() => loadConfig()).toThrow("process.exit:1");
    const logEntry = bootstrap.lastLogEntry();
    expect(logEntry.event).toBe("bootstrap_configuration_rejected");
    expect(logEntry.invalid_fields).toEqual(["REDIS_URL"]);
  });

  it("defaults TRUSTED_PROXY_HOPS to 0 and parses a whole number", () => {
    setEnv({ TRUSTED_PROXY_HOPS: undefined });
    expect(loadConfig().TRUSTED_PROXY_HOPS).toBe(0);

    setEnv({ TRUSTED_PROXY_HOPS: "2" });
    expect(loadConfig().TRUSTED_PROXY_HOPS).toBe(2);
  });

  it.each(["-1", "1.5", "two"])("rejects TRUSTED_PROXY_HOPS=%s", (value) => {
    setEnv({ TRUSTED_PROXY_HOPS: value });

    const stderrWrites: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation(((chunk: string | Uint8Array) => {
      stderrWrites.push(String(chunk));
      return true;
    }) as typeof process.stderr.write);
    vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`process.exit:${code}`);
    }) as never);

    expect(() => loadConfig()).toThrow("process.exit:1");
    const logEntry = JSON.parse(stderrWrites.join("").trim()) as Record<string, unknown>;
    expect(logEntry.event).toBe("bootstrap_validation_failed");
    expect(logEntry.invalid_fields).toEqual(["TRUSTED_PROXY_HOPS"]);
  });

  it("accepts the Redis state store with a URL and a custom key prefix", () => {
    setEnv({
      STATE_STORE: "redis",
      REDIS_URL: "redis://cache.internal:6379",
      REDIS_KEY_PREFIX: "codeshare-staging:",
    });

    const config = loadConfig();

    expect(config.STATE_STORE).toBe("redis");
    expect(config.REDIS_URL).toBe("redis://cache.internal:6379");
    expect(config.REDIS_KEY_PREFIX).toBe("codeshare-staging:");
  });

  it("rejects a cleartext REDIS_URL to a public host in production, without logging it", () => {
    setEnv({
      NODE_ENV: "production",
      STATE_STORE: "redis",
      REDIS_URL: "redis://default:hunter2@cache.example.com:6379",
    });
    const bootstrap = captureBootstrapExit();

    expect(() => loadConfig()).toThrow("process.exit:1");
    const logEntry = bootstrap.lastLogEntry();
    expect(logEntry).toMatchObject({
      event: "bootstrap_configuration_rejected",
      invalid_fields: ["REDIS_URL"],
      reason: "redis_url_cleartext",
    });
    expect(JSON.stringify(logEntry)).not.toContain("hunter2");
    expect(JSON.stringify(logEntry)).not.toContain("cache.example.com");
  });

  it.each([
    "rediss://default:hunter2@cache.example.com:6379",
    "redis://redis:6379",
    "redis://:hunter2@10.12.0.3:6379",
  ])("accepts REDIS_URL %s in production", (url) => {
    setEnv({ NODE_ENV: "production", STATE_STORE: "redis", REDIS_URL: url });

    expect(loadConfig().REDIS_URL).toBe(url);
  });

  it("ignores a cleartext REDIS_URL in production while the memory store is used", () => {
    setEnv({
      NODE_ENV: "production",
      STATE_STORE: "memory",
      REDIS_URL: "redis://cache.example.com:6379",
    });

    expect(loadConfig().STATE_STORE).toBe("memory");
  });

  it("does not read the old RELIABILITY_STORE name", () => {
    setEnv({
      STATE_STORE: undefined,
      RELIABILITY_STORE: "redis",
      REDIS_URL: undefined,
    });

    const config = loadConfig();

    expect(config.STATE_STORE).toBe("memory");
    expect(config).not.toHaveProperty("RELIABILITY_STORE");
  });

  it.each([
    "",
    "codeshare:*",
    "has space:",
    "x".repeat(65),
  ])("rejects the key prefix %j", (prefix) => {
    setEnv({ REDIS_KEY_PREFIX: prefix });
    const bootstrap = captureBootstrapExit();

    expect(() => loadConfig()).toThrow("process.exit:1");
    const logEntry = bootstrap.lastLogEntry();
    expect(logEntry.event).toBe("bootstrap_validation_failed");
    expect(logEntry.invalid_fields).toEqual(["REDIS_KEY_PREFIX"]);
  });
});
