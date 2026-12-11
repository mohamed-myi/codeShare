import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCapturingLogger } from "../../../__tests__/helpers/logCaptureHelper.js";
import { InstanceHeartbeat } from "../instanceHeartbeat.js";

const INSTANCE_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";
const INTERVAL_MS = 1_000;
const DEADLINE_MS = 100;
// One interval plus the command deadline of continuous beats.
const TRUST_MS = INTERVAL_MS + DEADLINE_MS;

type Reply = (command: string[]) => Promise<unknown>;
type FakeClient = ReturnType<typeof fakeClient>;

/** A command client that also emits "ready", like node-redis. */
function fakeClient(initialReply: Reply) {
  const commands: string[][] = [];
  let reply = initialReply;
  return Object.assign(new EventEmitter(), {
    commands,
    setReply(next: Reply) {
      reply = next;
    },
    sendCommand: (command: string[]) => {
      commands.push(command);
      return reply(command);
    },
  });
}

const healthy: Reply = async (command) => (command[0] === "SET" ? "OK" : 0);
const failing: Reply = async () => {
  throw new Error("connection reset");
};
const existsReply =
  (exists: number): Reply =>
  async (command) =>
    command[0] === "SET" ? "OK" : exists;

function heartbeatWith(
  client: FakeClient,
  logs = createCapturingLogger(),
  commandTimeoutMs = DEADLINE_MS,
) {
  return new InstanceHeartbeat({
    client,
    commandTimeoutMs,
    keyPrefix: "test:",
    instanceId: INSTANCE_ID,
    logger: logs.logger,
    ttlMs: 3_000,
    intervalMs: INTERVAL_MS,
  });
}

function countOf(client: FakeClient, name: string): number {
  return client.commands.filter((command) => command[0] === name).length;
}

describe("InstanceHeartbeat timer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("beats at start and on each interval, then stops after close", async () => {
    const client = fakeClient(healthy);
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

  it("beats when the client reconnects, and stops listening after close", async () => {
    const client = fakeClient(healthy);
    const heartbeat = heartbeatWith(client);
    await heartbeat.start();

    client.emit("ready");
    await vi.advanceTimersByTimeAsync(0);
    expect(countOf(client, "SET")).toBe(2);

    await heartbeat.close();
    client.emit("ready");
    await vi.advanceTimersByTimeAsync(0);
    expect(countOf(client, "SET")).toBe(2);
    expect(client.listenerCount("ready")).toBe(0);
  });

  it("skips a beat while the previous one is still waiting for Redis", async () => {
    const client = fakeClient(() => new Promise<never>(() => undefined));
    const heartbeat = heartbeatWith(client, createCapturingLogger(), 5_000);

    const started = heartbeat.start();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(countOf(client, "SET")).toBe(1);

    // The deadline frees the first beat, so the next tick sends again.
    await vi.advanceTimersByTimeAsync(3_000);
    await started;
    expect(countOf(client, "SET")).toBe(2);
    const closed = heartbeat.close();
    await vi.advanceTimersByTimeAsync(5_000);
    await closed;
  });

  it("says whether the first beat landed", async () => {
    const landed = heartbeatWith(fakeClient(healthy));
    const failed = heartbeatWith(fakeClient(failing));

    expect(await landed.start()).toBe(true);
    expect(await failed.start()).toBe(false);
    await landed.close();
    await failed.close();
  });

  it("is beating only while its last beat landed", async () => {
    const client = fakeClient(healthy);
    const heartbeat = heartbeatWith(client);
    expect(heartbeat.isBeating()).toBe(false);

    await heartbeat.start();
    expect(heartbeat.isBeating()).toBe(true);
    client.setReply(failing);
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    expect(heartbeat.isBeating()).toBe(false);
    client.setReply(healthy);
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    expect(heartbeat.isBeating()).toBe(true);

    await heartbeat.close();
    expect(heartbeat.isBeating()).toBe(false);
  });

  it("logs a failed beat and keeps going", async () => {
    const logs = createCapturingLogger();
    const heartbeat = heartbeatWith(fakeClient(failing), logs);

    await heartbeat.start();
    await vi.advanceTimersByTimeAsync(1_000);
    await heartbeat.close();

    expect(logs.byEvent("instance_heartbeat_failed")).toHaveLength(2);
    expect(logs.byEvent("instance_heartbeat_close_failed")).toHaveLength(1);
  });
});

describe("InstanceHeartbeat liveness", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** A started heartbeat whose own beats have succeeded for the whole trust window. */
  async function trustedHeartbeat(client: FakeClient): Promise<InstanceHeartbeat> {
    const heartbeat = heartbeatWith(client);
    await heartbeat.start();
    await vi.advanceTimersByTimeAsync(TRUST_MS);
    return heartbeat;
  }

  it.each([
    { exists: 1, liveness: "alive" },
    { exists: 0, liveness: "dead" },
  ])("reads $liveness from the key once its own beats are trusted", async ({
    exists,
    liveness,
  }) => {
    const heartbeat = await trustedHeartbeat(fakeClient(existsReply(exists)));

    expect(await heartbeat.isInstanceAlive(OTHER_ID)).toBe(liveness);
    await heartbeat.close();
  });

  it("is unknown before it starts and until its beats have lasted the trust window", async () => {
    const client = fakeClient(existsReply(0));
    const heartbeat = heartbeatWith(client);
    expect(await heartbeat.isInstanceAlive(OTHER_ID)).toBe("unknown");

    await heartbeat.start();
    await vi.advanceTimersByTimeAsync(TRUST_MS - 1);
    expect(await heartbeat.isInstanceAlive(OTHER_ID)).toBe("unknown");
    expect(countOf(client, "EXISTS")).toBe(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(await heartbeat.isInstanceAlive(OTHER_ID)).toBe("dead");
    await heartbeat.close();
  });

  it("is unknown after its own beat fails, until a new trust window passes", async () => {
    const client = fakeClient(existsReply(0));
    const heartbeat = await trustedHeartbeat(client);

    client.setReply(failing);
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    client.setReply(existsReply(0));
    expect(await heartbeat.isInstanceAlive(OTHER_ID)).toBe("unknown");

    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    expect(await heartbeat.isInstanceAlive(OTHER_ID)).toBe("unknown");
    await vi.advanceTimersByTimeAsync(TRUST_MS);
    expect(await heartbeat.isInstanceAlive(OTHER_ID)).toBe("dead");
    await heartbeat.close();
  });

  it("is unknown after its client reconnects, until a new trust window passes", async () => {
    const client = fakeClient(existsReply(0));
    const heartbeat = await trustedHeartbeat(client);

    client.emit("ready");
    await vi.advanceTimersByTimeAsync(0);
    expect(await heartbeat.isInstanceAlive(OTHER_ID)).toBe("unknown");

    await vi.advanceTimersByTimeAsync(TRUST_MS);
    expect(await heartbeat.isInstanceAlive(OTHER_ID)).toBe("dead");
    await heartbeat.close();
  });

  it("is unknown when the read fails", async () => {
    const client = fakeClient(existsReply(0));
    const heartbeat = await trustedHeartbeat(client);
    client.setReply(async (command) => {
      if (command[0] === "EXISTS") throw new Error("connection reset");
      return "OK";
    });

    expect(await heartbeat.isInstanceAlive(OTHER_ID)).toBe("unknown");
    await heartbeat.close();
  });

  it("is unknown for a malformed id, without calling Redis", async () => {
    const client = fakeClient(existsReply(0));
    const heartbeat = await trustedHeartbeat(client);

    expect(await heartbeat.isInstanceAlive("*")).toBe("unknown");
    expect(countOf(client, "EXISTS")).toBe(0);
    await heartbeat.close();
  });

  it("is unknown after close", async () => {
    const heartbeat = await trustedHeartbeat(fakeClient(existsReply(0)));
    await heartbeat.close();

    expect(await heartbeat.isInstanceAlive(OTHER_ID)).toBe("unknown");
  });
});

describe("InstanceHeartbeat", () => {
  it("doesn't keep the process alive", async () => {
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    const heartbeat = heartbeatWith(fakeClient(healthy));
    try {
      await heartbeat.start();
      const timer = setIntervalSpy.mock.results[0]?.value as NodeJS.Timeout;
      expect(timer.hasRef()).toBe(false);
    } finally {
      await heartbeat.close();
      setIntervalSpy.mockRestore();
    }
  });

  it("refuses a malformed instance id of its own", () => {
    expect(
      () =>
        new InstanceHeartbeat({
          client: fakeClient(healthy),
          commandTimeoutMs: 100,
          keyPrefix: "test:",
          instanceId: "bad id",
          logger: createCapturingLogger().logger,
        }),
    ).toThrow();
  });
});
