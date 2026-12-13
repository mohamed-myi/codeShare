import type { FastifyBaseLogger, FastifyInstance } from "fastify";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestConfig } from "../../__tests__/helpers/configHelper.js";
import { createCapturingLogger } from "../../__tests__/helpers/logCaptureHelper.js";
import { createStatusRouteDeps } from "../../__tests__/helpers/statusRouteHelper.js";
import { createJudge0Client } from "../../clients/Judge0Client.js";
import { statusRoutes } from "../../routes/status.js";
import { createCircuitStateLogger } from "../circuitStateLog.js";
import { createLogger } from "../logger.js";
import { metricsRegistry } from "../metrics/registry.js";

// AC-XC3: every breaker state change is logged as circuit_state_changed with dependency,
// from_state and to_state (warning when it opens, info otherwise), sets the
// circuit_state_<dependency> gauge, and an open adds 1 to circuit_breaker_trips_total in /metrics.

const PINO_INFO = 30;
const PINO_WARN = 40;
const METRICS_TOKEN = "metrics-token-0123456789abcdefghijklmnop";

async function buildMetricsApp(): Promise<FastifyInstance> {
  const app = Fastify({
    disableRequestLogging: true,
    loggerInstance: createLogger("silent") as FastifyBaseLogger,
  });
  await app.register(statusRoutes, {
    deps: createStatusRouteDeps({ metricsAuthToken: METRICS_TOKEN }),
  });
  await app.ready();
  return app;
}

function metricValue(body: string, name: string): number | undefined {
  const line = body.split("\n").find((entry) => entry.startsWith(`${name} `));
  return line === undefined ? undefined : Number(line.slice(name.length + 1));
}

describe("circuit state log (AC-XC3)", () => {
  let app: FastifyInstance | undefined;

  beforeEach(() => {
    metricsRegistry.reset();
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
    metricsRegistry.reset();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  async function scrape(): Promise<string> {
    app ??= await buildMetricsApp();
    const response = await app.inject({
      method: "GET",
      url: "/metrics",
      headers: { authorization: `Bearer ${METRICS_TOKEN}` },
    });
    expect(response.statusCode).toBe(200);
    return response.body;
  }

  it("logs an open at warning level with dependency, from_state and to_state", () => {
    const logs = createCapturingLogger();
    const onStateChange = createCircuitStateLogger(logs.logger, "judge0");

    onStateChange("closed", "open");

    const entries = logs.byEvent("circuit_state_changed");
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      event: "circuit_state_changed",
      level: PINO_WARN,
      dependency: "judge0",
      from_state: "closed",
      to_state: "open",
    });
  });

  it.each([
    ["open", "half_open"],
    ["half_open", "closed"],
  ] as const)("logs %s -> %s at info level", (from, to) => {
    const logs = createCapturingLogger();
    const onStateChange = createCircuitStateLogger(logs.logger, "groq");

    onStateChange(from, to);

    expect(logs.byEvent("circuit_state_changed")).toEqual([
      expect.objectContaining({
        level: PINO_INFO,
        dependency: "groq",
        from_state: from,
        to_state: to,
      }),
    ]);
  });

  it("logs a failed trial's reopen at warning level", () => {
    const logs = createCapturingLogger();
    const onStateChange = createCircuitStateLogger(logs.logger, "openai");

    onStateChange("half_open", "open");

    expect(logs.byEvent("circuit_state_changed")).toEqual([
      expect.objectContaining({
        level: PINO_WARN,
        dependency: "openai",
        from_state: "half_open",
        to_state: "open",
      }),
    ]);
  });

  it("sets the circuit_state_<dependency> gauge on each change", async () => {
    const onStateChange = createCircuitStateLogger(createLogger("silent"), "judge0");

    onStateChange("closed", "open");
    expect(metricValue(await scrape(), "circuit_state_judge0")).toBe(2);

    onStateChange("open", "half_open");
    expect(metricValue(await scrape(), "circuit_state_judge0")).toBe(1);

    onStateChange("half_open", "closed");
    expect(metricValue(await scrape(), "circuit_state_judge0")).toBe(0);
  });

  it("adds 1 to circuit_breaker_trips_total in GET /metrics each time a breaker opens", async () => {
    const judge0 = createCircuitStateLogger(createLogger("silent"), "judge0");
    const groq = createCircuitStateLogger(createLogger("silent"), "groq");

    judge0("closed", "open");
    expect(metricValue(await scrape(), "circuit_breaker_trips_total")).toBe(1);

    judge0("open", "half_open");
    judge0("half_open", "closed");
    expect(metricValue(await scrape(), "circuit_breaker_trips_total")).toBe(1);

    groq("closed", "open");
    expect(metricValue(await scrape(), "circuit_breaker_trips_total")).toBe(2);
    expect(metricValue(await scrape(), "circuit_state_groq")).toBe(2);
  });

  it("a real Judge0 breaker's changes reach the log and /metrics", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const logs = createCapturingLogger();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => new Response("down", { status: 500 })),
    );
    const client = createJudge0Client(
      createTestConfig({ JUDGE0_CB_FAILURE_THRESHOLD: 1, JUDGE0_CB_RESET_TIMEOUT_MS: 1_000 }),
      { onCircuitStateChange: createCircuitStateLogger(logs.logger, "judge0") },
    );

    await client.submit("x", 1_000).catch(() => {});
    vi.advanceTimersByTime(1_000);
    await client.submit("x", 1_000).catch(() => {});

    expect(
      logs.byEvent("circuit_state_changed").map((entry) => [entry.from_state, entry.to_state]),
    ).toEqual([
      ["closed", "open"],
      ["open", "half_open"],
      ["half_open", "open"],
    ]);
    vi.useRealTimers();
    const body = await scrape();
    expect(metricValue(body, "circuit_breaker_trips_total")).toBe(2);
    expect(metricValue(body, "circuit_state_judge0")).toBe(2);
  });
});
