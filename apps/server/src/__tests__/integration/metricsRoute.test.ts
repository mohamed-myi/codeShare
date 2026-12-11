import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import type { FastifyBaseLogger, FastifyInstance } from "fastify";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLogger } from "../../lib/logger.js";
import { appMetrics, registerProcessGauges } from "../../lib/metrics/appMetrics.js";
import { metricsRegistry } from "../../lib/metrics/registry.js";
import { registerPrivateAccessProtection } from "../../plugins/privateAccess.js";
import { registerRateLimit } from "../../plugins/rateLimit.js";
import { registerRequestLogging } from "../../plugins/requestLogging.js";
import { registerStaticAssets } from "../../plugins/staticAssets.js";
import { statusRoutes } from "../../routes/status.js";
import { createTestConfig } from "../helpers/configHelper.js";
import { createStatusRouteDeps } from "../helpers/statusRouteHelper.js";

const METRICS_TOKEN = "metrics-token-0123456789abcdefghijklmnop";
const SAME_LENGTH_WRONG_TOKEN = `${METRICS_TOKEN.slice(0, -1)}X`;

interface BuildOptions {
  metricsAuthToken?: string;
  privateAccess?: boolean;
  rateLimitPerMinute?: number;
  staticAssetDir?: string;
  logChunks?: string[];
}

function createMemoryStream(chunks: string[]): Writable {
  return new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(String(chunk));
      callback();
    },
  });
}

async function buildApp(options: BuildOptions = {}): Promise<FastifyInstance> {
  const logger = createLogger(options.logChunks ? "info" : "silent", {
    environment: "test",
    stream: createMemoryStream(options.logChunks ?? []),
    enablePretty: false,
    enableFileLogging: false,
  });
  const app = Fastify({
    disableRequestLogging: true,
    loggerInstance: logger as FastifyBaseLogger,
  });
  const config = createTestConfig({
    ENABLE_PRIVATE_ACCESS: options.privateAccess ?? false,
    ACCESS_SESSION_SECRET: "test-access-secret-that-is-long-enough",
    METRICS_AUTH_TOKEN: options.metricsAuthToken,
  });

  await registerRateLimit(app, { config });
  await registerRequestLogging(app, config);
  await app.register(statusRoutes, {
    deps: createStatusRouteDeps({
      metricsAuthToken: config.METRICS_AUTH_TOKEN,
      rateLimitPerMinute: options.rateLimitPerMinute,
    }),
  });
  registerPrivateAccessProtection(app, config);
  await registerStaticAssets(app, { staticAssetDir: options.staticAssetDir });
  await app.ready();
  return app;
}

function bearer(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

function expectBearerChallenge(response: {
  statusCode: number;
  headers: Record<string, unknown>;
  body: string;
}): void {
  expect(response.statusCode).toBe(401);
  expect(response.headers["www-authenticate"]).toBe("Bearer");
  expect(response.body).not.toContain("# TYPE");
}

describe("GET /metrics", () => {
  let app: FastifyInstance | undefined;
  let staticAssetDir: string | undefined;
  let disposeGauges: () => void;

  beforeEach(() => {
    metricsRegistry.reset();
    disposeGauges = registerProcessGauges({
      getActiveRooms: () => 4,
      getSocketConnections: () => 6,
      getYjsConnections: () => 5,
    });
    appMetrics.executionsCompleted.inc(3);
    appMetrics.executionLatencyMs.record(800);
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
    if (staticAssetDir) {
      await rm(staticAssetDir, { recursive: true, force: true });
      staticAssetDir = undefined;
    }
    disposeGauges();
    metricsRegistry.reset();
  });

  describe("without METRICS_AUTH_TOKEN", () => {
    it("returns 404 as if the route did not exist", async () => {
      app = await buildApp();

      const plain = await app.inject({ method: "GET", url: "/metrics" });
      const withHeader = await app.inject({
        method: "GET",
        url: "/metrics",
        headers: bearer(METRICS_TOKEN),
      });
      const head = await app.inject({ method: "HEAD", url: "/metrics" });
      const unknown = await app.inject({ method: "GET", url: "/no-such-route" });

      expect(plain.statusCode).toBe(404);
      expect(withHeader.statusCode).toBe(404);
      expect(head.statusCode).toBe(404);
      expect(plain.json()).toEqual({
        ...unknown.json(),
        message: "Route GET:/metrics not found",
      });
      expect(plain.headers["www-authenticate"]).toBeUndefined();
    });

    it("returns 404 instead of the SPA shell when static assets are served", async () => {
      staticAssetDir = await mkdtemp(join(tmpdir(), "codeshare-metrics-"));
      await writeFile(join(staticAssetDir, "index.html"), "<!doctype html><div id=root></div>");
      app = await buildApp({ staticAssetDir });

      const response = await app.inject({
        method: "GET",
        url: "/metrics",
        headers: { accept: "text/html" },
      });

      expect(response.statusCode).toBe(404);
      expect(response.body).not.toContain("<div id=root>");
    });

    it("is not rate limited, so a 429 cannot reveal the route", async () => {
      app = await buildApp({ rateLimitPerMinute: 1 });

      await app.inject({ method: "GET", url: "/metrics" });
      const second = await app.inject({ method: "GET", url: "/metrics" });

      expect(second.statusCode).toBe(404);
    });
  });

  describe("with METRICS_AUTH_TOKEN", () => {
    it("returns Prometheus text exposition for the right token", async () => {
      app = await buildApp({ metricsAuthToken: METRICS_TOKEN });

      const res = await app.inject({
        method: "GET",
        url: "/metrics",
        headers: bearer(METRICS_TOKEN),
      });

      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toContain("text/plain");
      expect(res.body).toContain("# TYPE executions_completed_total counter");
      expect(res.body).toContain("# TYPE active_rooms gauge");
      expect(res.body).toContain("execution_latency_ms_bucket");
    });

    it("accepts the Bearer scheme in any letter case", async () => {
      app = await buildApp({ metricsAuthToken: METRICS_TOKEN });

      const res = await app.inject({
        method: "GET",
        url: "/metrics",
        headers: { authorization: `bearer ${METRICS_TOKEN}` },
      });

      expect(res.statusCode).toBe(200);
    });

    it("returns 401 with a Bearer challenge without an Authorization header", async () => {
      app = await buildApp({ metricsAuthToken: METRICS_TOKEN });

      expectBearerChallenge(await app.inject({ method: "GET", url: "/metrics" }));
    });

    it("returns 401 for a wrong token of the same length", async () => {
      app = await buildApp({ metricsAuthToken: METRICS_TOKEN });

      expectBearerChallenge(
        await app.inject({
          method: "GET",
          url: "/metrics",
          headers: bearer(SAME_LENGTH_WRONG_TOKEN),
        }),
      );
    });

    it("returns 401 for tokens of a different length", async () => {
      app = await buildApp({ metricsAuthToken: METRICS_TOKEN });

      for (const token of [METRICS_TOKEN.slice(0, 16), `${METRICS_TOKEN}x`, "x"]) {
        expectBearerChallenge(
          await app.inject({ method: "GET", url: "/metrics", headers: bearer(token) }),
        );
      }
    });

    it("returns 401 for a wrong scheme or a malformed header", async () => {
      app = await buildApp({ metricsAuthToken: METRICS_TOKEN });

      const headers = [
        `Basic ${METRICS_TOKEN}`,
        `Token ${METRICS_TOKEN}`,
        METRICS_TOKEN,
        "Bearer",
        "Bearer ",
        `Bearer ${METRICS_TOKEN} extra`,
      ];
      for (const authorization of headers) {
        expectBearerChallenge(
          await app.inject({ method: "GET", url: "/metrics", headers: { authorization } }),
        );
      }
    });

    it("applies the same check to HEAD requests", async () => {
      app = await buildApp({ metricsAuthToken: METRICS_TOKEN });

      const denied = await app.inject({ method: "HEAD", url: "/metrics" });
      const allowed = await app.inject({
        method: "HEAD",
        url: "/metrics",
        headers: bearer(METRICS_TOKEN),
      });

      expect(denied.statusCode).toBe(401);
      expect(denied.headers["www-authenticate"]).toBe("Bearer");
      expect(allowed.statusCode).toBe(200);
      expect(allowed.body).toBe("");
    });

    it("applies the same check to percent-encoded paths and query strings", async () => {
      app = await buildApp({ metricsAuthToken: METRICS_TOKEN });

      expectBearerChallenge(await app.inject({ method: "GET", url: "/%6Detrics" }));
      expectBearerChallenge(await app.inject({ method: "GET", url: "/metrics?format=text" }));
      const encodedAllowed = await app.inject({
        method: "GET",
        url: "/%6Detrics",
        headers: bearer(METRICS_TOKEN),
      });
      expect(encodedAllowed.statusCode).toBe(200);
      expect(encodedAllowed.body).toContain("# TYPE");
    });

    it("does not serve metrics on a trailing-slash or upper-case path", async () => {
      app = await buildApp({ metricsAuthToken: METRICS_TOKEN });

      for (const url of ["/metrics/", "/METRICS", "/Metrics"]) {
        for (const headers of [{}, bearer(METRICS_TOKEN)]) {
          const response = await app.inject({ method: "GET", url, headers });
          expect(response.statusCode).toBe(404);
          expect(response.body).not.toContain("# TYPE");
        }
      }
    });

    it("does not serve metrics on variant paths when static assets are served", async () => {
      staticAssetDir = await mkdtemp(join(tmpdir(), "codeshare-metrics-"));
      await writeFile(join(staticAssetDir, "index.html"), "<!doctype html><div id=root></div>");
      app = await buildApp({ metricsAuthToken: METRICS_TOKEN, staticAssetDir });

      const unauthenticated = await app.inject({ method: "GET", url: "/metrics" });
      expectBearerChallenge(unauthenticated);
      for (const url of ["/metrics/", "/METRICS"]) {
        const response = await app.inject({ method: "GET", url, headers: bearer(METRICS_TOKEN) });
        expect(response.body).not.toContain("# TYPE");
      }
    });

    it("keeps the rate limit, counting rejected requests", async () => {
      app = await buildApp({ metricsAuthToken: METRICS_TOKEN, rateLimitPerMinute: 2 });

      const first = await app.inject({ method: "GET", url: "/metrics", headers: bearer("x") });
      const second = await app.inject({ method: "GET", url: "/metrics", headers: bearer("y") });
      const third = await app.inject({
        method: "GET",
        url: "/metrics",
        headers: bearer(METRICS_TOKEN),
      });

      expect(first.statusCode).toBe(401);
      expect(second.statusCode).toBe(401);
      expect(third.statusCode).toBe(429);
    });

    it("never writes the configured or presented token to the logs", async () => {
      const logChunks: string[] = [];
      app = await buildApp({ metricsAuthToken: METRICS_TOKEN, logChunks });

      await app.inject({ method: "GET", url: "/metrics", headers: bearer(METRICS_TOKEN) });
      await app.inject({
        method: "GET",
        url: "/metrics",
        headers: bearer(SAME_LENGTH_WRONG_TOKEN),
      });
      await app.inject({
        method: "GET",
        url: "/metrics",
        headers: bearer(METRICS_TOKEN.slice(0, 20)),
      });
      await app.inject({
        method: "GET",
        url: "/metrics",
        headers: { authorization: `Basic ${METRICS_TOKEN}` },
      });
      await app.close();
      app = undefined;

      const output = logChunks.join("");
      expect(output).toContain('"event":"metrics_request_rejected"');
      expect(output).toContain('"reason":"invalid_token"');
      expect(output).toContain('"reason":"missing_token"');
      expect(output).not.toContain(METRICS_TOKEN);
      expect(output).not.toContain(SAME_LENGTH_WRONG_TOKEN);
      expect(output).not.toContain(METRICS_TOKEN.slice(0, 20));
    });
  });

  describe("with private access on", () => {
    it("governs /metrics by its own token only, without an invite cookie", async () => {
      app = await buildApp({ metricsAuthToken: METRICS_TOKEN, privateAccess: true });

      const denied = await app.inject({ method: "GET", url: "/metrics" });
      const allowed = await app.inject({
        method: "GET",
        url: "/metrics",
        headers: bearer(METRICS_TOKEN),
      });

      expectBearerChallenge(denied);
      expect(denied.json()).not.toEqual({ error: "Access required." });
      expect(allowed.statusCode).toBe(200);
      expect(allowed.body).toContain("# TYPE");
    });

    it("still returns 404 when no token is configured", async () => {
      app = await buildApp({ privateAccess: true });

      const response = await app.inject({ method: "GET", url: "/metrics" });

      expect(response.statusCode).toBe(404);
    });
  });

  describe("GET /api/status", () => {
    it("stays public with or without a metrics token and private access", async () => {
      for (const options of [
        {},
        { metricsAuthToken: METRICS_TOKEN },
        { metricsAuthToken: METRICS_TOKEN, privateAccess: true },
      ]) {
        app = await buildApp(options);
        const response = await app.inject({ method: "GET", url: "/api/status" });
        expect(response.statusCode).toBe(200);
        await app.close();
        app = undefined;
      }
    });
  });
});
