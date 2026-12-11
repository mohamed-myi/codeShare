import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCapturingLogger } from "../../../__tests__/helpers/logCaptureHelper.js";
import { InstanceHeartbeat, type InstanceHeartbeatOptions } from "../instanceHeartbeat.js";
import { type FakeClient, failing, fakeClient, healthy } from "./fakeHeartbeatClient.js";

const INTERVAL_MS = 1_000;
const TTL_MS = 3_000;

const DEADLINE_MS = 100;

function heartbeatWith(
  client: FakeClient,
  logs = createCapturingLogger(),
  extra: Partial<InstanceHeartbeatOptions> = {},
) {
  return new InstanceHeartbeat({
    client,
    commandTimeoutMs: DEADLINE_MS,
    keyPrefix: "test:",
    instanceId: "11111111-1111-4111-8111-111111111111",
    logger: logs.logger,
    ttlMs: TTL_MS,
    intervalMs: INTERVAL_MS,
    ...extra,
  });
}

describe("InstanceHeartbeat lapse", () => {
  let client: FakeClient;
  let heartbeat: InstanceHeartbeat;

  beforeEach(() => {
    vi.useFakeTimers();
    client = fakeClient(healthy);
  });

  afterEach(async () => {
    await heartbeat.close();
    vi.useRealTimers();
  });

  it("tells listeners when a beat lands a TTL or more after the last landed one", async () => {
    heartbeat = heartbeatWith(client);
    const onLapse = vi.fn();
    heartbeat.onLapse(onLapse);
    await heartbeat.start();

    client.setReply(failing);
    await vi.advanceTimersByTimeAsync(TTL_MS);
    expect(onLapse).not.toHaveBeenCalled();
    client.setReply(healthy);
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);

    expect(onLapse).toHaveBeenCalledExactlyOnceWith(TTL_MS + INTERVAL_MS);
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    expect(onLapse).toHaveBeenCalledTimes(1);
  });

  it("stays quiet after a shorter gap and on the first beat", async () => {
    heartbeat = heartbeatWith(client);
    const onLapse = vi.fn();
    heartbeat.onLapse(onLapse);
    await heartbeat.start();

    client.setReply(failing);
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    client.setReply(healthy);
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);

    expect(onLapse).not.toHaveBeenCalled();
  });

  it("logs a failing listener, still runs the others and counts the beat as landed", async () => {
    const logs = createCapturingLogger();
    heartbeat = heartbeatWith(client, logs);
    const after = vi.fn();
    heartbeat.onLapse(() => {
      throw new Error("listener failed");
    });
    heartbeat.onLapse(after);
    await heartbeat.start();
    client.setReply(failing);
    await vi.advanceTimersByTimeAsync(TTL_MS);
    client.setReply(healthy);

    await vi.advanceTimersByTimeAsync(INTERVAL_MS);

    expect(after).toHaveBeenCalledTimes(1);
    expect(heartbeat.isBeating()).toBe(true);
    expect(logs.byEvent("instance_heartbeat_lapse_listener_failed")).toHaveLength(1);
  });

  it("stops telling a listener that unsubscribed", async () => {
    heartbeat = heartbeatWith(client);
    const onLapse = vi.fn();
    const unsubscribe = heartbeat.onLapse(onLapse);
    await heartbeat.start();
    unsubscribe();

    client.setReply(failing);
    await vi.advanceTimersByTimeAsync(TTL_MS);
    client.setReply(healthy);
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);

    expect(onLapse).not.toHaveBeenCalled();
  });
});

describe("InstanceHeartbeat clock", () => {
  let heartbeat: InstanceHeartbeat;
  let now = 0;
  const clock = () => now;

  beforeEach(() => {
    vi.useFakeTimers();
    now = 0;
  });

  afterEach(async () => {
    await heartbeat.close();
    vi.useRealTimers();
  });

  it("measures with its own monotonic clock, so a wall clock step back hides no lapse", async () => {
    heartbeat = heartbeatWith(fakeClient(healthy), undefined, { clock });
    const onLapse = vi.fn();
    heartbeat.onLapse(onLapse);
    await heartbeat.beat();

    now += TTL_MS;
    vi.setSystemTime(Date.now() - 60 * 60 * 1000);

    expect(heartbeat.isBeating()).toBe(false);
    await heartbeat.beat();
    expect(onLapse).toHaveBeenCalledExactlyOnceWith(TTL_MS);
  });

  it("binds users only while the key outlives a room write that starts now and its last attempt", async () => {
    const writeMs = 500;
    heartbeat = heartbeatWith(fakeClient(healthy), undefined, { clock, bindWriteMs: writeMs });
    expect(heartbeat.canBindUsers()).toBe(false);
    await heartbeat.beat();

    // The last attempt can start at the end of the budget, then read and write: 1 deadline each.
    now = TTL_MS - 2 * DEADLINE_MS - writeMs - 1;
    expect(heartbeat.canBindUsers()).toBe(true);
    now += 1;
    expect(heartbeat.canBindUsers()).toBe(false);
    // Readiness keeps the smaller margin.
    expect(heartbeat.isBeating()).toBe(true);

    await heartbeat.close();
    now = 0;
    expect(heartbeat.canBindUsers()).toBe(false);
  });
});
