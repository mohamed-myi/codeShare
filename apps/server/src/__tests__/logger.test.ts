import { Writable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { buildBootstrapLogEntry, createLogger, roomCodeLogFields } from "../lib/logger.js";

function createMemoryStream(chunks: string[]): Writable {
  return new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(String(chunk));
      callback();
    },
  });
}

describe("createLogger", () => {
  const originalNodeEnv = process.env.NODE_ENV;

  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv;
  });

  it("initializes in development without throwing", () => {
    process.env.NODE_ENV = "development";

    expect(() => createLogger("info")).not.toThrow();
  });

  it("emits structured JSON with base metadata and redacted secrets", async () => {
    const chunks: string[] = [];
    const stream = createMemoryStream(chunks);
    const logger = createLogger("info", {
      environment: "production",
      service: "codeshare-server",
      stream,
      enablePretty: false,
      enableFileLogging: false,
    });

    logger.info(
      {
        event: "auth_event_rejected",
        headers: {
          authorization: "Bearer super-secret",
        },
        reconnectToken: "deadbeefdeadbeefdeadbeefdeadbeef",
        previousReconnectToken: "feedfacefeedfacefeedfacefeedface",
      },
      "Auth rejected",
    );

    await new Promise((resolve) => logger.flush(resolve));

    const entry = JSON.parse(chunks.join("").trim()) as Record<string, unknown>;
    expect(entry.service).toBe("codeshare-server");
    expect(entry.environment).toBe("production");
    expect(entry.event).toBe("auth_event_rejected");
    expect(entry.headers).toEqual({ authorization: "[REDACTED]" });
    expect(entry.reconnectToken).toBe("[REDACTED]");
    expect(entry.previousReconnectToken).toBe("[REDACTED]");
  });
});

describe("createLogger output for Cloud Logging", () => {
  type Environment = "development" | "production" | "test";

  function createCapturingLogger(environment: Environment, appVersion?: string) {
    const chunks: string[] = [];
    const logger = createLogger("trace", {
      environment,
      appVersion,
      stream: createMemoryStream(chunks),
      enablePretty: false,
      enableFileLogging: false,
    });
    const entries = (): Array<Record<string, unknown>> =>
      chunks
        .join("")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
    return { logger, entries };
  }

  it("reports an error log with an Error to Error Reporting in production", () => {
    const { logger, entries } = createCapturingLogger("production", "abc1234");
    const error = new Error("database unavailable");

    logger.error({ event: "problem_load_failed", err: error }, "Failed to load problem");

    const [entry] = entries();
    expect(entry.severity).toBe("ERROR");
    expect(entry.level).toBe(50);
    expect(entry.message).toBe("Failed to load problem");
    expect(entry.msg).toBeUndefined();
    expect(entry.event).toBe("problem_load_failed");
    expect(entry.stack_trace).toBe(error.stack);
    expect(String(entry.stack_trace)).toMatch(/^Error: database unavailable\n {4}at /);
    expect(entry.serviceContext).toEqual({ service: "codeshare", version: "abc1234" });
    expect(entry.time).toEqual(expect.any(String));
  });

  it("reports an Error passed as the only argument, and from child loggers", () => {
    const { logger, entries } = createCapturingLogger("production", "abc1234");
    const first = new Error("first");
    const second = new TypeError("second");

    logger.error(first);
    logger.child({ request_id: "req-1" }).fatal({ event: "uncaught_exception", err: second });

    const [direct, child] = entries();
    expect(direct.severity).toBe("ERROR");
    expect(direct.message).toBe("first");
    expect(direct.stack_trace).toBe(first.stack);
    expect(child.severity).toBe("CRITICAL");
    expect(child.request_id).toBe("req-1");
    expect(child.message).toBe("second");
    expect(child.stack_trace).toBe(second.stack);
    expect(child.serviceContext).toEqual({ service: "codeshare", version: "abc1234" });
  });

  it("maps each pino level to a Cloud Logging severity in production", () => {
    const { logger, entries } = createCapturingLogger("production", "abc1234");

    logger.trace("t");
    logger.debug("d");
    logger.info("i");
    logger.warn("w");
    logger.error("e");
    logger.fatal("f");

    expect(entries().map((entry) => [entry.message, entry.severity])).toEqual([
      ["t", "DEBUG"],
      ["d", "DEBUG"],
      ["i", "INFO"],
      ["w", "WARNING"],
      ["e", "ERROR"],
      ["f", "CRITICAL"],
    ]);
  });

  it("adds no Error Reporting fields below error level or without an Error", () => {
    const { logger, entries } = createCapturingLogger("production", "abc1234");

    logger.info({ event: "server_listening" }, "Listening");
    logger.warn({ event: "metrics_persist_failed", err: new Error("timeout") });
    logger.error({ event: "execution_configuration_missing" });
    logger.error({ event: "unhandled_rejection", err: "not an error" });

    for (const entry of entries()) {
      expect(entry).not.toHaveProperty("stack_trace");
      expect(entry).not.toHaveProperty("serviceContext");
    }
    expect(entries()[0].severity).toBe("INFO");
  });

  it("omits the version from serviceContext when none is given", () => {
    const { logger, entries } = createCapturingLogger("production");

    logger.error({ err: new Error("boom") });

    expect(entries()[0].serviceContext).toEqual({ service: "codeshare" });
  });

  it("still redacts secrets on production error entries", () => {
    const { logger, entries } = createCapturingLogger("production", "abc1234");

    logger.error(
      {
        event: "auth_event_rejected",
        err: new Error("rejected"),
        headers: { authorization: "Bearer super-secret", cookie: "session=secret-cookie" },
        token: "secret-token-value",
        reconnectToken: "deadbeefdeadbeefdeadbeefdeadbeef",
      },
      "Auth rejected",
    );

    const [entry] = entries();
    expect(entry.headers).toEqual({ authorization: "[REDACTED]", cookie: "[REDACTED]" });
    expect(entry.token).toBe("[REDACTED]");
    expect(entry.reconnectToken).toBe("[REDACTED]");
    const line = JSON.stringify(entry);
    expect(line).not.toContain("super-secret");
    expect(line).not.toContain("secret-cookie");
    expect(line).not.toContain("secret-token-value");
  });

  it.each(["development", "test"] as const)("keeps the %s output unchanged", (environment) => {
    const { logger, entries } = createCapturingLogger(environment, "abc1234");
    const error = new Error("boom");

    logger.info({ event: "server_listening" }, "Listening");
    logger.error({ event: "problem_load_failed", err: error }, "Failed to load problem");

    const [info, failure] = entries();
    expect(Object.keys(info).sort()).toEqual(
      ["environment", "event", "level", "msg", "service", "time"].sort(),
    );
    expect(info.level).toBe(30);
    expect(info.msg).toBe("Listening");
    expect(failure.level).toBe(50);
    expect(failure.msg).toBe("Failed to load problem");
    expect(failure.err).toMatchObject({ type: "Error", message: "boom", stack: error.stack });
    for (const entry of [info, failure]) {
      expect(entry).not.toHaveProperty("severity");
      expect(entry).not.toHaveProperty("message");
      expect(entry).not.toHaveProperty("stack_trace");
      expect(entry).not.toHaveProperty("serviceContext");
    }
  });
});

describe("buildBootstrapLogEntry", () => {
  it.each([
    ["error", "ERROR"],
    ["warn", "WARNING"],
    ["info", "INFO"],
  ] as const)("adds a Cloud Logging severity to %s entries in production", (level, severity) => {
    const entry = buildBootstrapLogEntry({
      environment: "production",
      level,
      event: "bootstrap_validation_failed",
    });

    expect(entry.severity).toBe(severity);
    expect(entry.level).toBe(level);
    expect(entry.event).toBe("bootstrap_validation_failed");
  });

  it.each(["development", "test"])("keeps the %s entry unchanged", (environment) => {
    const entry = buildBootstrapLogEntry({
      environment,
      level: "error",
      event: "bootstrap_validation_failed",
    });

    expect(Object.keys(entry).sort()).toEqual(
      ["environment", "event", "level", "service", "timestamp"].sort(),
    );
  });
});

describe("roomCodeLogFields", () => {
  it("keeps the raw room code in development", () => {
    expect(roomCodeLogFields("abc-xyz", "development")).toEqual({
      room_code: "abc-xyz",
    });
  });

  it("hashes room codes outside development", () => {
    expect(roomCodeLogFields("abc-xyz", "production")).toEqual({
      room_code_hash: expect.any(String),
    });
  });
});
