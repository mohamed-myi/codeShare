import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCapturingLogger } from "../../../__tests__/helpers/logCaptureHelper.js";
import { RoomStoreUnavailableError } from "../../roomStoreErrors.js";
import { InstanceHeartbeat } from "../instanceHeartbeat.js";

const INSTANCE_ID = "11111111-1111-4111-8111-111111111111";

function fakeClient(reply: (command: string[]) => Promise<unknown>) {
  const commands: string[][] = [];
  return {
    commands,
    sendCommand: (command: string[]) => {
      commands.push(command);
      return reply(command);
    },
  };
}

function heartbeatWith(
  client: ReturnType<typeof fakeClient>,
  logs = createCapturingLogger(),
  commandTimeoutMs = 100,
) {
  return new InstanceHeartbeat({
    client,
    commandTimeoutMs,
    keyPrefix: "test:",
    instanceId: INSTANCE_ID,
    logger: logs.logger,
    ttlMs: 3_000,
    intervalMs: 1_000,
  });
}

describe("InstanceHeartbeat timer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("beats at start and on each interval, then stops after close", async () => {
    const client = fakeClient(async (command) => (command[0] === "SET" ? "OK" : 1));
    const heartbeat = heartbeatWith(client);

    await heartbeat.start();
    await vi.advanceTimersByTimeAsync(2_000);
    await heartbeat.close();
    await vi.advanceTimersByTimeAsync(5_000);

    expect(client.commands).toEqual([
      ["SET", `test:instance:${INSTANCE_ID}`, "1", "PX", "3000"],
      ["SET", `test:instance:${INSTANCE_ID}`, "1", "PX", "3000"],
      ["SET", `test:instance:${INSTANCE_ID}`, "1", "PX", "3000"],
      ["DEL", `test:instance:${INSTANCE_ID}`],
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("skips a beat while the previous one is still waiting for Redis", async () => {
    const client = fakeClient(() => new Promise<never>(() => undefined));
    const heartbeat = heartbeatWith(client, createCapturingLogger(), 5_000);
    const setCount = () => client.commands.filter((command) => command[0] === "SET").length;

    const started = heartbeat.start();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(setCount()).toBe(1);

    // The deadline frees the first beat, so the next tick sends again.
    await vi.advanceTimersByTimeAsync(3_000);
    await started;
    expect(setCount()).toBe(2);
    const closed = heartbeat.close();
    await vi.advanceTimersByTimeAsync(5_000);
    await closed;
  });

  it("logs a failed beat and keeps going", async () => {
    const logs = createCapturingLogger();
    const client = fakeClient(async () => {
      throw new Error("connection reset");
    });
    const heartbeat = heartbeatWith(client, logs);

    await heartbeat.start();
    await vi.advanceTimersByTimeAsync(1_000);
    await heartbeat.close();

    expect(logs.byEvent("instance_heartbeat_failed")).toHaveLength(2);
    expect(logs.byEvent("instance_heartbeat_close_failed")).toHaveLength(1);
  });
});

describe("InstanceHeartbeat", () => {
  it("doesn't keep the process alive", async () => {
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    const heartbeat = heartbeatWith(
      fakeClient(async (command) => (command[0] === "SET" ? "OK" : 1)),
    );
    try {
      await heartbeat.start();
      const timer = setIntervalSpy.mock.results[0]?.value as NodeJS.Timeout;
      expect(timer.hasRef()).toBe(false);
    } finally {
      await heartbeat.close();
      setIntervalSpy.mockRestore();
    }
  });

  it("rejects a liveness check with a typed error when Redis fails", async () => {
    const heartbeat = heartbeatWith(
      fakeClient(async () => {
        throw new Error("connection reset");
      }),
    );

    await expect(heartbeat.isInstanceAlive(INSTANCE_ID)).rejects.toBeInstanceOf(
      RoomStoreUnavailableError,
    );
  });

  it("treats a malformed id as not alive without calling Redis", async () => {
    const client = fakeClient(async () => 1);
    const heartbeat = heartbeatWith(client);

    expect(await heartbeat.isInstanceAlive("*")).toBe(false);
    expect(client.commands).toEqual([]);
  });

  it("refuses a malformed instance id of its own", () => {
    expect(
      () =>
        new InstanceHeartbeat({
          client: fakeClient(async () => "OK"),
          commandTimeoutMs: 100,
          keyPrefix: "test:",
          instanceId: "bad id",
          logger: createCapturingLogger().logger,
        }),
    ).toThrow();
  });
});
