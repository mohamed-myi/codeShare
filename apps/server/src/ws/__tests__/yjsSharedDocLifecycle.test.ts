import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  type CapturedLogs,
  createCapturingLogger,
} from "../../__tests__/helpers/logCaptureHelper.js";
import {
  describeWithRedis,
  nextEvent,
  type ProcessFailureTracker,
  type RedisProxy,
  startRedisProxy,
  trackProcessFailures,
} from "../../__tests__/helpers/redisTestHelper.js";
import {
  startYjsInstance,
  TEST_ROOM,
  textOf,
  type YjsInstanceOptions,
  type YjsTestInstance,
} from "../../__tests__/helpers/yjsInstanceHelper.js";
import { connectRedisClients, type RedisClients } from "../../lib/redis/clients.js";
import { snapshotKey } from "../../lib/redis/yjsSnapshotStore.js";
import type { DocLease } from "../roomDocs.js";
import { encodeFrame, FrameKind, newInstanceId } from "../yjsFrames.js";
import { updateChannel } from "../yjsRedisRoom.js";

const BOILERPLATE = "def solve(nums):\n    pass\n";
const EMPTY_REPLICATION = {
  rooms: 0,
  listeners: 0,
  saveTimers: 0,
  pendingSyncs: 0,
  remoteAwarenessInstances: 0,
  backgroundTimers: 0,
};

describeWithRedis("Shared Yjs document lifecycle and failures", (redis) => {
  let logs: CapturedLogs;
  let keyPrefix: string;
  let inspector: RedisClients;
  let unhandled: ProcessFailureTracker;
  let proxy: RedisProxy | undefined;
  const instances: YjsTestInstance[] = [];
  const leases: DocLease[] = [];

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
    proxy?.resume();
    for (const lease of leases.splice(0)) lease.release();
    await Promise.all(instances.splice(0).map((instance) => instance.close()));
    await proxy?.stop();
    proxy = undefined;
    await inspector.close();
    await unhandled.settle();
    unhandled.dispose();
    expect(unhandled.failures).toEqual([]);
  });

  async function start(
    options: Partial<Omit<YjsInstanceOptions, "keyPrefix" | "logger">> = {},
  ): Promise<YjsTestInstance> {
    const instance = await startYjsInstance({
      redisUrl: redis.url,
      keyPrefix,
      logger: logs.logger,
      ...options,
    });
    instances.push(instance);
    return instance;
  }

  async function retain(instance: YjsTestInstance): Promise<Y.Doc> {
    const lease = await instance.server.registry.retainDoc(TEST_ROOM);
    leases.push(lease);
    return lease.doc;
  }

  function publishRaw(body: Uint8Array): Promise<number> {
    const frame = encodeFrame(FrameKind.Update, newInstanceId(), body);
    return inspector.command.publish(updateChannel(keyPrefix, TEST_ROOM), frame);
  }

  it("lets one instance at a time replace the text, so the boilerplate appears once", async () => {
    let inside = 0;
    let mostInside = 0;
    const insideSwitchLease = async () => {
      inside += 1;
      mostInside = Math.max(mostInside, inside);
      await inspector.command.ping();
      inside -= 1;
    };
    const a = await start({ redis: { testHooks: { insideSwitchLease } } });
    const b = await start({ redis: { testHooks: { insideSwitchLease } } });
    const [docA, docB] = [await retain(a), await retain(b)];
    docA.getText("monaco").insert(0, "old code");
    await vi.waitFor(() => expect(textOf(docB)).toBe("old code"));

    await Promise.all([
      a.server.docs.replaceText(TEST_ROOM, BOILERPLATE),
      b.server.docs.replaceText(TEST_ROOM, BOILERPLATE),
    ]);

    expect(mostInside).toBe(1);
    await vi.waitFor(() => {
      expect(textOf(docA)).toBe(BOILERPLATE);
      expect(textOf(docB)).toBe(BOILERPLATE);
    });
  });

  it("reports a text replace as done when only the save after the write failed", async () => {
    const afterSnapshotRead = async () => {
      throw new Error("save failed in test");
    };
    const a = await start({ redis: { testHooks: { afterSnapshotRead } } });
    const docA = await retain(a);
    docA.getText("monaco").insert(0, "old code");

    await a.server.docs.replaceText(TEST_ROOM, BOILERPLATE);

    expect(textOf(docA)).toBe(BOILERPLATE);
    expect(logs.byEvent("yjs_snapshot_save_failed").length).toBeGreaterThan(0);
  });

  it("deletes the snapshot on room destroy and frees the doc on every instance", async () => {
    const a = await start({ redis: { tuning: { saveDebounceMs: 10 } } });
    const b = await start();
    const docA = await retain(a);
    await retain(b);
    docA.getText("monaco").insert(0, "to be destroyed");
    await vi.waitFor(async () =>
      expect(await inspector.command.exists(snapshotKey(keyPrefix, TEST_ROOM))).toBe(1),
    );

    a.destroyRoom(TEST_ROOM);

    await vi.waitFor(async () => {
      expect(await inspector.command.exists(snapshotKey(keyPrefix, TEST_ROOM))).toBe(0);
      for (const instance of [a, b]) {
        expect(instance.server.registry.inspect()).toEqual({
          docs: 0,
          connections: 0,
          leases: 0,
          idleTimers: 0,
          teardowns: 0,
          replication: EMPTY_REPLICATION,
        });
      }
    });
  });

  it("rejects and logs an update from Redis over the document size limit", async () => {
    const b = await start({ maxDocBytes: 1_024 });
    const docB = await retain(b);

    await publishRaw(new Uint8Array(2_048).fill(0x81));

    await vi.waitFor(() =>
      expect(logs.byEvent("yjs_remote_message_rejected")).toEqual([
        expect.objectContaining({ reason: "message_too_large", size_bytes: 2_048 }),
      ]),
    );
    expect(textOf(docB)).toBe("");
  });

  it("keeps applying messages after one that fails to apply", async () => {
    const b = await start();
    const docB = await retain(b);
    const valid = new Y.Doc();
    valid.getText("monaco").insert(0, "still listening");

    await publishRaw(Uint8Array.from([0xff, 0xff, 0xff, 0xff, 0x0f]));
    await publishRaw(Y.encodeStateAsUpdate(valid));

    await vi.waitFor(() => expect(textOf(docB)).toBe("still listening"));
    expect(logs.byEvent("yjs_remote_message_failed")).toHaveLength(1);
    expect(logs.text()).not.toContain("still listening");
    valid.destroy();
  });

  it("keeps local editing working while Redis stalls and converges after it answers", async () => {
    proxy = await startRedisProxy(redis.url);
    const tuning = { resyncIntervalMs: 50 };
    const a = await start({ redisUrl: proxy.url, commandTimeoutMs: 200, redis: { tuning } });
    const b = await start();
    const [docA, docB] = [await retain(a), await retain(b)];
    const localReader = await retain(a);

    proxy.pause();
    docA.getText("monaco").insert(0, "A during stall ");
    docB.getText("monaco").insert(0, "B during stall ");
    expect(textOf(localReader)).toContain("A during stall ");
    await vi.waitFor(() => expect(logs.byEvent("yjs_publish_failed").length).toBeGreaterThan(0));
    proxy.resume();

    await vi.waitFor(
      () => {
        expect(textOf(docA)).toContain("B during stall ");
        expect(textOf(docB)).toContain("A during stall ");
        expect(textOf(docB)).toBe(textOf(docA));
      },
      { timeout: 5_000 },
    );
  });

  it("resyncs after a dropped connection, exchanging edits each side missed", async () => {
    proxy = await startRedisProxy(redis.url);
    const tuning = { resyncIntervalMs: 50, saveDebounceMs: 60_000, saveMaxDelayMs: 60_000 };
    const a = await start({ redisUrl: proxy.url, commandTimeoutMs: 200, redis: { tuning } });
    const b = await start({ redis: { tuning } });
    const [docA, docB] = [await retain(a), await retain(b)];
    const lost = nextEvent(a.clients.subscriber, "error");
    await proxy.stop();
    await lost;

    docA.getText("monaco").insert(0, "A offline ");
    docB.getText("monaco").insert(0, "B while A was away ");
    const ready = nextEvent(a.clients.subscriber, "ready");
    await proxy.restore();
    await ready;

    await vi.waitFor(
      () => {
        expect(textOf(docA)).toContain("B while A was away ");
        expect(textOf(docB)).toContain("A offline ");
      },
      { timeout: 5_000 },
    );
  });
});
