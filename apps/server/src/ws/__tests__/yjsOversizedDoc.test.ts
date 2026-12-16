import { RESP_TYPES } from "redis";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  type CapturedLogs,
  createCapturingLogger,
} from "../../__tests__/helpers/logCaptureHelper.js";
import {
  describeWithRedis,
  type ProcessFailureTracker,
  trackProcessFailures,
} from "../../__tests__/helpers/redisTestHelper.js";
import {
  connectYjsClient,
  startYjsInstance,
  TEST_ROOM,
  textOf,
  type YjsInstanceOptions,
  type YjsTestClient,
  type YjsTestInstance,
} from "../../__tests__/helpers/yjsInstanceHelper.js";
import { connectRedisClients, type RedisClients } from "../../lib/redis/clients.js";
import { snapshotKey } from "../../lib/redis/yjsSnapshotStore.js";
import type { DocLease } from "../roomDocs.js";

const NO_DEBOUNCE_SAVE = { saveDebounceMs: 60_000, saveMaxDelayMs: 60_000 };
const MAX_DOC_BYTES = 2_048;
// A client closed after it connected comes back after 100ms, so at most 1 idle check fits.
const IDLE_BETWEEN_RECONNECTS_MS = 60;

describeWithRedis("Yjs document over the size limit", (redis) => {
  let logs: CapturedLogs;
  let keyPrefix: string;
  let inspector: RedisClients;
  let unhandled: ProcessFailureTracker;
  const instances: YjsTestInstance[] = [];
  const leases: DocLease[] = [];
  const clients: YjsTestClient[] = [];

  beforeEach(async () => {
    logs = createCapturingLogger();
    keyPrefix = redis.uniqueKeyPrefix();
    unhandled = trackProcessFailures();
    inspector = await connectRedisClients({
      url: redis.url,
      connectTimeoutMs: 1_000,
      logger: logs.logger,
    });
  });

  afterEach(async () => {
    for (const client of clients.splice(0)) client.destroy();
    for (const lease of leases.splice(0)) lease.release();
    await Promise.all(instances.splice(0).map((instance) => instance.close()));
    await inspector.close();
    await unhandled.settle();
    unhandled.dispose();
    expect(unhandled.failures).toEqual([]);
  });

  async function start(redisOptions: YjsInstanceOptions["redis"]): Promise<YjsTestInstance> {
    const instance = await startYjsInstance({
      redisUrl: redis.url,
      keyPrefix,
      logger: logs.logger,
      redis: redisOptions,
      maxDocBytes: MAX_DOC_BYTES,
    });
    instances.push(instance);
    return instance;
  }

  /** A on its own saves "a" * 1200, then merges B's edit to go over the limit. */
  async function startOversizedRoom(idleUnloadMs?: number) {
    let saveAttempts = 0;
    const afterSnapshotRead = async () => {
      saveAttempts += 1;
    };
    const tuning = { saveDebounceMs: 10 };
    const a = await start({ idleUnloadMs, tuning, testHooks: { afterSnapshotRead } });
    const b = await start({ tuning: NO_DEBOUNCE_SAVE });
    const leaseA = await a.server.registry.retainDoc(TEST_ROOM);
    const leaseB = await b.server.registry.retainDoc(TEST_ROOM);
    leases.push(leaseB);
    leaseA.doc.getText("monaco").insert(0, "a".repeat(1_200));
    const key = snapshotKey(keyPrefix, TEST_ROOM);
    await vi.waitFor(async () => expect(await inspector.command.exists(key)).toBe(1));
    leaseB.doc.getText("monaco").insert(0, "b".repeat(1_200));
    await vi.waitFor(() => expect(textOf(leaseA.doc)).toHaveLength(2_400));
    const before = saveAttempts;
    return { a, leaseA, attemptsSinceMerge: () => saveAttempts - before };
  }

  /** A browser tab: closed on its first message to an oversized doc, then back in 100ms. */
  async function startReconnectingClient(instance: YjsTestInstance, connects: number) {
    const client = connectYjsClient(instance.url);
    clients.push(client);
    await vi.waitFor(
      () => expect(logs.byEvent("yjs_client_connected").length).toBeGreaterThanOrEqual(connects),
      { timeout: 5_000 },
    );
  }

  it("keeps a doc over the size limit loaded while it's in use, with 1 warning", async () => {
    const { a, leaseA, attemptsSinceMerge } = await startOversizedRoom();
    leases.push(leaseA);

    leaseA.doc.getText("monaco").insert(0, "x");
    await vi.waitFor(() => expect(attemptsSinceMerge()).toBe(1));
    leaseA.doc.getText("monaco").insert(0, "y");
    await vi.waitFor(() => expect(attemptsSinceMerge()).toBe(2));

    expect(a.server.registry.docCount()).toBe(1);
    expect(logs.byEvent("yjs_snapshot_save_rejected")).toHaveLength(1);
    expect(logs.byEvent("yjs_oversized_doc_dropped")).toEqual([]);
  });

  it("drops an idle doc over the size limit after 3 tries and keeps the last snapshot", async () => {
    const { a, leaseA, attemptsSinceMerge } = await startOversizedRoom(20);

    leaseA.release();

    await vi.waitFor(() => expect(logs.byEvent("yjs_oversized_doc_dropped")).toHaveLength(1));
    expect(logs.byEvent("yjs_oversized_doc_dropped")[0]).toMatchObject({
      level: 50,
      size_bytes: expect.any(Number),
    });
    expect(logs.text()).not.toContain("aaaa");
    expect(attemptsSinceMerge()).toBe(3);
    // The drop is logged before teardown. Redis counts both listeners until the
    // asynchronous unsubscribe replies arrive, even after the room is detached.
    await vi.waitFor(() => {
      expect(a.server.registry.inspect()).toEqual({
        docs: 0,
        connections: 0,
        leases: 0,
        idleTimers: 0,
        teardowns: 0,
        replication: {
          rooms: 0,
          listeners: 0,
          saveTimers: 0,
          pendingSyncs: 0,
          remoteAwarenessInstances: 0,
          backgroundTimers: 0,
        },
      });
    });
    const binary = inspector.command.withTypeMapping({ [RESP_TYPES.BLOB_STRING]: Buffer });
    const saved = new Y.Doc();
    const state = await binary.hGet(snapshotKey(keyPrefix, TEST_ROOM), "state");
    if (state) Y.applyUpdate(saved, state);
    expect(textOf(saved)).toBe("a".repeat(1_200));
    saved.destroy();
  });

  it("reads Redis once, not on every leave, while a client reconnects in a loop", async () => {
    const { a, leaseA, attemptsSinceMerge } = await startOversizedRoom(60_000);
    leaseA.release();

    await startReconnectingClient(a, 6);

    expect(logs.byEvent("yjs_document_rejected").length).toBeGreaterThanOrEqual(5);
    expect(attemptsSinceMerge()).toBe(1);
    expect(a.server.registry.docCount()).toBe(1);
  });

  it("drops an oversized doc after 3 idle tries even while a client reconnects", async () => {
    const { a, leaseA } = await startOversizedRoom(IDLE_BETWEEN_RECONNECTS_MS);
    leaseA.release();

    await startReconnectingClient(a, 1);

    await vi.waitFor(
      () => expect(logs.byEvent("yjs_oversized_doc_dropped").length).toBeGreaterThanOrEqual(1),
      { timeout: 5_000 },
    );
    expect(logs.byEvent("yjs_client_connected").length).toBeGreaterThanOrEqual(2);
  });
});
