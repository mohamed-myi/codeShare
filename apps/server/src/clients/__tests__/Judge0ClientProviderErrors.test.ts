import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestConfig } from "../../__tests__/helpers/configHelper.js";
import type { CircuitState } from "../../lib/circuitBreaker.js";
import { dependencyErrorLogFields } from "../../lib/dependencyError.js";
import { createJudge0Client } from "../Judge0Client.js";

// AC-H1a: a Judge0 answer that isn't 2xx is named by its kind and carries a short, clean copy of the
// provider's body for the logs. AC-XC3 and AC-XC4 at the client: the breaker reports its state
// changes and lets 1 half open trial through, and the client exposes wouldReject().

const API_KEY = "sk-judge0-secret-abc123";
const config = createTestConfig({ GROQ_API_KEY: undefined, JUDGE0_API_KEY: API_KEY });

function okBody() {
  return {
    stdout: "ok",
    stderr: null,
    status: { id: 3, description: "Accepted" },
    time: "0.01",
    memory: 1024,
  };
}

function okResponse(): Response {
  return new Response(JSON.stringify(okBody()), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function failingStatus(status: number, body: string): void {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation(async () => new Response(body, { status })),
  );
}

async function submitError(client = createJudge0Client(config)): Promise<Record<string, unknown>> {
  const error = await client.submit("print('hello')", 5_000).then(
    () => {
      throw new Error("expected the submit to fail");
    },
    (caught: unknown) => caught,
  );
  return error as Record<string, unknown>;
}

describe("Judge0 HTTP failures (AC-H1a)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it.each([
    [401, "auth_rejected"],
    [403, "auth_rejected"],
    [429, "rate_limited"],
    [500, "http_error"],
    [502, "http_error"],
    [404, "http_error"],
  ])("names a %i answer %s and keeps the provider message", async (status, errorType) => {
    failingStatus(status, `{"message":"provider said ${status}"}`);

    const error = await submitError();

    expect(error).toMatchObject({
      dependency: "judge0",
      operation: "submit",
      errorType,
      statusCode: status,
      isTimeout: false,
      providerMessage: `{"message":"provider said ${status}"}`,
    });
  });

  it.each([
    [401, "auth_rejected"],
    [403, "auth_rejected"],
    [429, "rate_limited"],
    [500, "http_error"],
  ])("puts error_type, status_code and provider_message in the log fields for %i", async (status, errorType) => {
    failingStatus(status, "You are not subscribed to this API.");

    const error = await submitError();
    const fields = dependencyErrorLogFields(error);

    expect(String(error.message)).not.toContain("You are not subscribed");

    expect(fields).toMatchObject({
      dependency: "judge0",
      error_type: errorType,
      status_code: status,
      provider_message: "You are not subscribed to this API.",
    });
  });

  it("keeps at most the first 200 characters of the body", async () => {
    failingStatus(403, "x".repeat(450));

    const error = await submitError();

    expect(error.providerMessage).toBe("x".repeat(200));
    expect(dependencyErrorLogFields(error).provider_message).toBe("x".repeat(200));
  });

  it("removes line breaks from the body", async () => {
    failingStatus(500, "Bad\r\nGateway\nfrom\rupstream");

    const message = (await submitError()).providerMessage;

    expect(typeof message).toBe("string");
    expect(message).not.toMatch(/[\r\n]/);
    expect(message).toContain("Bad");
    expect(message).toContain("Gateway");
    expect(message).toContain("upstream");
  });

  it("replaces every copy of the API key with [redacted]", async () => {
    failingStatus(401, `{"message":"Invalid key ${API_KEY}","key":"${API_KEY}"}`);

    const error = await submitError();
    const message = String(error.providerMessage);

    expect(message).not.toContain(API_KEY);
    expect(message).toBe('{"message":"Invalid key [redacted]","key":"[redacted]"}');
    expect(JSON.stringify(dependencyErrorLogFields(error))).not.toContain(API_KEY);
  });

  it("leaves the provider message out when the body can't be read", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(
        async () =>
          new Response(
            new ReadableStream({
              pull(controller) {
                controller.error(new Error("socket hang up"));
              },
            }),
            { status: 403 },
          ),
      ),
    );

    const error = await submitError();

    expect(error).toMatchObject({ errorType: "auth_rejected", statusCode: 403 });
    expect(error.providerMessage).toBeUndefined();
    expect(dependencyErrorLogFields(error).provider_message).toBeUndefined();
  });

  it("an empty body still names the error type", async () => {
    failingStatus(429, "");

    const error = await submitError();

    expect(error).toMatchObject({ errorType: "rate_limited", statusCode: 429 });
  });
});

describe("Judge0 client breaker (AC-XC3, AC-XC4)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("reports each breaker state change through onCircuitStateChange", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const changes: Array<[CircuitState, CircuitState]> = [];
    const fetchMock = vi.fn().mockImplementation(async () => new Response("down", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    const client = createJudge0Client(
      { ...config, JUDGE0_CB_FAILURE_THRESHOLD: 1, JUDGE0_CB_RESET_TIMEOUT_MS: 1_000 },
      { onCircuitStateChange: (from, to) => changes.push([from, to]) },
    );

    await submitError(client);
    expect(changes).toEqual([["closed", "open"]]);

    vi.advanceTimersByTime(1_000);
    expect(changes).toEqual([
      ["closed", "open"],
      ["open", "half_open"],
    ]);

    fetchMock.mockImplementation(async () => okResponse());
    await client.submit("print('hello')", 5_000);
    expect(changes).toEqual([
      ["closed", "open"],
      ["open", "half_open"],
      ["half_open", "closed"],
    ]);
  });

  it("wouldReject() is false while closed and true while open", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => new Response("down", { status: 500 })),
    );
    const client = createJudge0Client({ ...config, JUDGE0_CB_FAILURE_THRESHOLD: 1 });

    expect(client.wouldReject()).toBe(false);
    await submitError(client);
    expect(client.getCircuitState()).toBe("open");
    expect(client.wouldReject()).toBe(true);
  });

  it("half open sends 1 trial to Judge0 and refuses the calls made while it runs", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const fetchMock = vi.fn().mockImplementation(async () => new Response("down", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    const client = createJudge0Client({
      ...config,
      JUDGE0_CB_FAILURE_THRESHOLD: 1,
      JUDGE0_CB_RESET_TIMEOUT_MS: 1_000,
    });
    await submitError(client);
    vi.advanceTimersByTime(1_000);
    expect(client.getCircuitState()).toBe("half_open");
    expect(client.wouldReject()).toBe(false);

    let finishTrial: (response: Response) => void = () => {};
    fetchMock.mockReset();
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finishTrial = resolve;
        }),
    );
    fetchMock.mockImplementation(async () => okResponse());

    const trial = client.submit("print('trial')", 5_000);
    expect(client.wouldReject()).toBe(true);

    const refused = await submitError(client);
    expect(refused).toMatchObject({ dependency: "judge0", errorType: "circuit_open" });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    finishTrial(okResponse());
    await expect(trial).resolves.toMatchObject({ stdout: "ok" });
    expect(client.getCircuitState()).toBe("closed");
    expect(client.wouldReject()).toBe(false);
  });
});
