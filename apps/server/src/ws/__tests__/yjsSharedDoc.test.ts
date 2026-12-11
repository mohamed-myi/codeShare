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
  deferred,
  startYjsInstance,
  TEST_ROOM,
  textOf,
  type YjsInstanceOptions,
  type YjsTestInstance,
} from "../../__tests__/helpers/yjsInstanceHelper.js";
import { connectRedisClients, type RedisClients } from "../../lib/redis/clients.js";
import { snapshotKey } from "../../lib/redis/yjsSnapshotStore.js";
import type { DocLease } from "../roomDocs.js";
import { decodeFrame, encodeFrame, FrameKind, newInstanceId } from "../yjsFrames.js";
import { updateChannel } from "../yjsRedisRoom.js";
import { RemoteOrigin } from "../yjsSharedDoc.js";

const NO_DEBOUNCE_SAVE = { saveDebounceMs: 60_000, saveMaxDelayMs: 60_000 };

describeWithRedis("Shared Yjs document across instances", (redis) => {
  let logs: CapturedLogs;
  let keyPrefix: string;
  let inspector: RedisClients;
  let unhandled: ProcessFailureTracker;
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
    for (const lease of leases.splice(0)) lease.release();
    await Promise.all(instances.splice(0).map((instance) => instance.close()));
    await inspector.close();
    await unhandled.settle();
    unhandled.dispose();
    expect(unhandled.failures).toEqual([]);
  });

  async function start(
    redisOptions: YjsInstanceOptions["redis"] = {},
    maxDocBytes?: number,
  ): Promise<YjsTestInstance> {
    const instance = await startYjsInstance({
      redisUrl: redis.url,
      keyPrefix,
      logger: logs.logger,
      redis: redisOptions,
      maxDocBytes,
    });
    instances.push(instance);
    return instance;
  }

  async function retain(instance: YjsTestInstance): Promise<Y.Doc> {
    const lease = await instance.server.registry.retainDoc(TEST_ROOM);
    leases.push(lease);
    return lease.doc;
  }

  async function closeInstance(instance: YjsTestInstance): Promise<void> {
    instances.splice(instances.indexOf(instance), 1);
    await instance.close();
  }

  /** Changes a doc without publishing it, as if pub/sub had lost the update. */
  function insertUnpublished(doc: Y.Doc, text: string): void {
    const source = new Y.Doc();
    source.getText("monaco").insert(0, text);
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(source), new RemoteOrigin("test"));
    source.destroy();
  }

  it("sends edits from each instance to the other, bytes above 0x7f included", async () => {
    const [a, b] = [await start(), await start()];
    const [docA, docB] = [await retain(a), await retain(b)];

    docA.getText("monaco").insert(0, "from A é😀");
    await vi.waitFor(() => expect(textOf(docB)).toBe("from A é😀"));
    docB.getText("monaco").insert(textOf(docB).length, " and B");

    await vi.waitFor(() => expect(textOf(docA)).toBe("from A é😀 and B"));
  });

  it("never sends a received update back to the channel", async () => {
    const [a, b] = [await start(), await start()];
    const [docA, docB] = [await retain(a), await retain(b)];
    const senders: string[] = [];
    const mirror = new Y.Doc();
    await inspector.subscriber.subscribe(
      updateChannel(keyPrefix, TEST_ROOM),
      (message: Buffer) => {
        const frame = decodeFrame(message);
        if (frame?.kind !== FrameKind.Update) return;
        senders.push(frame.instanceId);
        Y.applyUpdate(mirror, frame.body);
      },
      true,
    );

    docA.getText("monaco").insert(0, "1");
    await vi.waitFor(() => expect(textOf(docB)).toBe("1"));
    docB.getText("monaco").insert(1, "2");
    await vi.waitFor(() => expect(textOf(docA)).toBe("12"));
    docA.getText("monaco").insert(2, "3");

    // An echo is sent before the sender's next edit, so it would show up by now.
    await vi.waitFor(() => expect(textOf(mirror)).toBe("123"));
    expect(senders).toHaveLength(3);
    expect(senders[0]).toBe(senders[2]);
    expect(senders[1]).not.toBe(senders[0]);
    mirror.destroy();
  });

  it("converges when both instances edit at the same time", async () => {
    const [a, b] = [await start(), await start()];
    const [docA, docB] = [await retain(a), await retain(b)];

    docA.getText("monaco").insert(0, "aaa");
    docB.getText("monaco").insert(0, "bbb");

    await vi.waitFor(() => {
      expect(textOf(docA)).toHaveLength(6);
      expect(textOf(docB)).toBe(textOf(docA));
    });
  });

  it("keeps an update published between the subscribe and the snapshot read", async () => {
    const writer = await start();
    (await writer.server.registry.retainDoc(TEST_ROOM)).doc.getText("monaco").insert(0, "saved");
    await closeInstance(writer);
    const late = new Y.Doc();
    late.getText("monaco").insert(0, "late ");
    let reader: YjsTestInstance | undefined;
    const afterSubscribe = async () => {
      // Published by an instance that doesn't answer sync requests, so only the channel has it.
      const frame = encodeFrame(FrameKind.Update, newInstanceId(), Y.encodeStateAsUpdate(late));
      await inspector.command.publish(updateChannel(keyPrefix, TEST_ROOM), frame);
      await vi.waitFor(() =>
        expect(textOf(reader?.server.registry.findDoc(TEST_ROOM))).toContain("late"),
      );
    };
    reader = await start({ testHooks: { afterSubscribe } });

    const text = textOf(await reader.server.registry.loadDoc(TEST_ROOM));

    expect(text).toContain("late ");
    expect(text).toContain("saved");
    late.destroy();
  });

  it("gives a server reader without clients the edits another instance hasn't saved", async () => {
    const a = await start({ tuning: NO_DEBOUNCE_SAVE });
    (await retain(a)).getText("monaco").insert(0, "unsaved");
    const b = await start();

    const doc = await b.server.registry.loadDoc(TEST_ROOM);

    expect(textOf(doc)).toBe("unsaved");
    expect(await inspector.command.exists(snapshotKey(keyPrefix, TEST_ROOM))).toBe(0);
  });

  it("saves after the debounce, frees the idle doc, and a fresh instance loads it", async () => {
    const a = await start({ idleUnloadMs: 20, tuning: { saveDebounceMs: 10 } });
    const lease = await a.server.registry.retainDoc(TEST_ROOM);
    lease.doc.getText("monaco").insert(0, "persisted é😀");
    lease.release();

    await vi.waitFor(() =>
      expect(a.server.registry.inspect()).toMatchObject({
        docs: 0,
        teardowns: 0,
        replication: { rooms: 0, listeners: 0, saveTimers: 0 },
      }),
    );
    const channel = updateChannel(keyPrefix, TEST_ROOM);
    expect((await inspector.command.pubSubNumSub(channel))[channel]).toBe(0);
    const binary = inspector.command.withTypeMapping({ [RESP_TYPES.BLOB_STRING]: Buffer });
    const state = await binary.hGet(snapshotKey(keyPrefix, TEST_ROOM), "state");
    expect(state?.some((byte) => byte > 0x7f)).toBe(true);

    const b = await start();
    expect(textOf(await b.server.registry.loadDoc(TEST_ROOM))).toBe("persisted é😀");
  });

  it("merges two saves that read the same snapshot, so neither loses edits", async () => {
    let reads = 0;
    const bothRead = deferred();
    const afterSnapshotRead = async () => {
      reads += 1;
      if (reads === 2) bothRead.resolve();
      if (reads <= 2) await bothRead.promise;
    };
    const a = await start({ tuning: NO_DEBOUNCE_SAVE, testHooks: { afterSnapshotRead } });
    const b = await start({ tuning: NO_DEBOUNCE_SAVE, testHooks: { afterSnapshotRead } });
    insertUnpublished(await retain(a), "only on A ");
    insertUnpublished(await retain(b), "only on B ");

    await Promise.all([closeInstance(a), closeInstance(b)]);

    expect(logs.byEvent("yjs_snapshot_save_conflict").length).toBeGreaterThan(0);
    const text = textOf(await (await start()).server.registry.loadDoc(TEST_ROOM));
    expect(text).toContain("only on A ");
    expect(text).toContain("only on B ");
  });

  it("saves an edit received from an instance that never saves it", async () => {
    const a = await start({ tuning: NO_DEBOUNCE_SAVE });
    const b = await start({ tuning: { ...NO_DEBOUNCE_SAVE, remoteSaveDebounceMs: 20 } });
    const [docA, docB] = [await retain(a), await retain(b)];

    docA.getText("monaco").insert(0, "only A had it");
    await vi.waitFor(() => expect(textOf(docB)).toBe("only A had it"));

    const key = snapshotKey(keyPrefix, TEST_ROOM);
    await vi.waitFor(async () => expect(await inspector.command.exists(key)).toBe(1));
    expect(a.server.registry.inspect().replication.saveTimers).toBe(1);
  });

  /** A on its own saves "a" * 1200, then merges B's edit to go over a 2048-byte limit. */
  async function startOversizedRoom(idleUnloadMs?: number) {
    let saveAttempts = 0;
    const afterSnapshotRead = async () => {
      saveAttempts += 1;
    };
    const tuning = { saveDebounceMs: 10 };
    const a = await start({ idleUnloadMs, tuning, testHooks: { afterSnapshotRead } }, 2_048);
    const b = await start({ tuning: NO_DEBOUNCE_SAVE }, 2_048);
    const leaseA = await a.server.registry.retainDoc(TEST_ROOM);
    const docB = await retain(b);
    leaseA.doc.getText("monaco").insert(0, "a".repeat(1_200));
    const key = snapshotKey(keyPrefix, TEST_ROOM);
    await vi.waitFor(async () => expect(await inspector.command.exists(key)).toBe(1));
    docB.getText("monaco").insert(0, "b".repeat(1_200));
    await vi.waitFor(() => expect(textOf(leaseA.doc)).toHaveLength(2_400));
    const before = saveAttempts;
    return { a, leaseA, attemptsSinceMerge: () => saveAttempts - before };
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
    const binary = inspector.command.withTypeMapping({ [RESP_TYPES.BLOB_STRING]: Buffer });
    const saved = new Y.Doc();
    const state = await binary.hGet(snapshotKey(keyPrefix, TEST_ROOM), "state");
    if (state) Y.applyUpdate(saved, state);
    expect(textOf(saved)).toBe("a".repeat(1_200));
    saved.destroy();
  });
});
