import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestConfig } from "../../__tests__/helpers/configHelper.js";
import { createJudge0Client } from "../../clients/Judge0Client.js";
import { MemoryReliabilityStore } from "../reliabilityStore.js";
import { createRunnerAccessRecorder, runJudge0KeyCheck } from "../runnerAccess.js";

const config = createTestConfig({
  JUDGE0_API_URL: "http://localhost/judge0",
  JUDGE0_CB_FAILURE_THRESHOLD: 1,
});
function setup() {
  const store = new MemoryReliabilityStore();
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const client = createJudge0Client(config, {
    runnerAccess: createRunnerAccessRecorder(store, logger),
  });
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  return { store, logger, client, request };
}

describe("runner access", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    [401, "rejected", "error"],
    [403, "rejected", "error"],
    [404, "failed", "warn"],
    [429, "failed", "warn"],
    [500, "failed", "warn"],
  ] as const)("checks the key on %i without tripping the breaker", async (status, result, level) => {
    const { client, request, logger, store } = setup();
    request.mockResolvedValue(new Response("key test-key\ninvalid", { status }));
    await runJudge0KeyCheck(client, logger, "test");
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(
      "http://localhost/judge0/about",
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({ "X-RapidAPI-Key": "test-key" }),
        signal: expect.any(AbortSignal),
      }),
    );
    expect(logger[level]).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "judge0_key_check",
        result,
        status_code: status,
        provider_message: "key [redacted] invalid",
      }),
    );
    expect((await store.getRunnerAccess())?.status).toBe(
      result === "rejected" ? "rejected" : undefined,
    );
    expect(client.getCircuitState()).toBe("closed");
  });

  it("uses the request timeout on a stalled startup probe", async () => {
    const { client, request, logger, store } = setup();
    const timeout = vi.spyOn(AbortSignal, "timeout");
    try {
      request.mockRejectedValue(new DOMException("Timed out", "TimeoutError"));
      await runJudge0KeyCheck(client, logger, "test");
      expect(timeout).toHaveBeenCalledWith(config.JUDGE0_REQUEST_TIMEOUT_MS);
      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ result: "failed" }));
      expect(await store.getRunnerAccess()).toBeNull();
    } finally {
      timeout.mockRestore();
    }
  });

  it("checks access outside the open breaker without resetting it", async () => {
    const { client, request, logger, store } = setup();
    request
      .mockResolvedValueOnce(new Response("", { status: 401 }))
      .mockResolvedValueOnce(new Response("{}"));
    await expect(client.submit("print(1)", 1000)).rejects.toThrow();
    expect((await store.getRunnerAccess())?.status).toBe("rejected");
    expect(client.getCircuitState()).toBe("open");
    await runJudge0KeyCheck(client, logger, "production");
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ event: "judge0_key_check", result: "ok" }),
    );
    expect((await store.getRunnerAccess())?.status).toBe("accepting");
    expect(client.getCircuitState()).toBe("open");
    expect(request.mock.calls[0][1].headers).toEqual(request.mock.calls[1][1].headers);
  });

  it("uses the HTTP status even when a run response is malformed", async () => {
    const { client, request, store } = setup();
    await store.recordRunnerAccess("rejected");
    request.mockResolvedValue(new Response("{}"));
    await expect(client.submit("print(1)", 1000)).rejects.toThrow();
    expect((await store.getRunnerAccess())?.status).toBe("accepting");
  });

  it("leaves access unchanged for transient run failures", async () => {
    const { client, request, store } = setup();
    await store.recordRunnerAccess("rejected");
    request.mockResolvedValue(new Response("", { status: 429 }));
    await expect(client.submit("print(1)", 1000)).rejects.toThrow();
    expect((await store.getRunnerAccess())?.status).toBe("rejected");
  });

  it("skips development and catches network errors", async () => {
    const { client, request, logger, store } = setup();
    request.mockRejectedValue(new Error("offline"));
    await runJudge0KeyCheck(client, logger, "development");
    expect(request).not.toHaveBeenCalled();
    await runJudge0KeyCheck(client, logger, "test");
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: "judge0_key_check", result: "failed" }),
    );
    expect(await store.getRunnerAccess()).toBeNull();
  });

  it("drops failed writes and failed body reads without changing check or run outcomes", async () => {
    const { client, request, logger, store } = setup();
    vi.spyOn(store, "recordRunnerAccess").mockRejectedValue(new Error("offline"));
    const response = new Response("", { status: 403 });
    vi.spyOn(response, "text").mockRejectedValue(new Error("broken body"));
    request
      .mockResolvedValueOnce(response)
      .mockResolvedValueOnce(Response.json({ status: { id: 3 } }));
    await runJudge0KeyCheck(client, logger, "test");
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ result: "rejected", status_code: 403 }),
    );
    await expect(client.submit("print(1)", 1000)).resolves.toMatchObject({ status: { id: 3 } });
    expect(logger.warn).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: "runner_access_write_failed" }),
    );
  });
});
