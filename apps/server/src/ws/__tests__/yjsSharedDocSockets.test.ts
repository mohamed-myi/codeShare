import { afterEach, beforeEach, expect, it, vi } from "vitest";
import WebSocket from "ws";
import * as awarenessProtocol from "y-protocols/awareness.js";
import * as Y from "yjs";
import {
  type CapturedLogs,
  createCapturingLogger,
} from "../../__tests__/helpers/logCaptureHelper.js";
import {
  describeWithRedis,
  type ProcessFailureTracker,
  type RedisProxy,
  startRedisProxy,
  trackProcessFailures,
} from "../../__tests__/helpers/redisTestHelper.js";
import {
  connectYjsClient,
  type Deferred,
  deferred,
  startYjsInstance,
  TEST_ROOM,
  TEST_TOKEN,
  textOf,
  type YjsInstanceOptions,
  type YjsTestClient,
  type YjsTestInstance,
} from "../../__tests__/helpers/yjsInstanceHelper.js";
import { connectRedisClients, type RedisClients } from "../../lib/redis/clients.js";
import { snapshotKey } from "../../lib/redis/yjsSnapshotStore.js";
import { YJS_CLOSE_LOAD_BUFFER_FULL, YJS_CLOSE_TRY_AGAIN } from "../yjsConnection.js";
import { encodeFrame, FrameKind, newInstanceId } from "../yjsFrames.js";
import { awarenessChannel } from "../yjsRedisRoom.js";

const MESSAGE_SYNC = 0;
const SYNC_UPDATE = 2;

function closeCode(ws: WebSocket): Promise<number> {
  return new Promise((resolve) => ws.once("close", (code: number) => resolve(code)));
}

function userNames(client: YjsTestClient): string[] {
  return [...client.provider.awareness.getStates().values()].flatMap((state) =>
    typeof state.user?.name === "string" ? [state.user.name] : [],
  );
}

/** Resolves when a socket on the instance receives a Yjs update message. */
function nextUpdateMessage(instance: YjsTestInstance): Promise<void> {
  return new Promise((resolve) => {
    instance.server.wss.once("connection", (ws: WebSocket) => {
      ws.on("message", (data) => {
        const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : undefined;
        if (bytes?.[0] === MESSAGE_SYNC && bytes[1] === SYNC_UPDATE) resolve();
      });
    });
  });
}

describeWithRedis("Shared Yjs document at the WebSocket boundary", (redis) => {
  let logs: CapturedLogs;
  let keyPrefix: string;
  let inspector: RedisClients;
  let unhandled: ProcessFailureTracker;
  let proxy: RedisProxy | undefined;
  const instances: YjsTestInstance[] = [];
  const clients: YjsTestClient[] = [];
  const sockets: WebSocket[] = [];
  const heldLoads: Deferred[] = [];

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
    for (const hold of heldLoads.splice(0)) hold.resolve();
    for (const client of clients.splice(0)) client.destroy();
    for (const ws of sockets.splice(0)) ws.terminate();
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

  function connect(instance: YjsTestInstance): YjsTestClient {
    const client = connectYjsClient(instance.url);
    clients.push(client);
    return client;
  }

  function connectRaw(instance: YjsTestInstance): WebSocket {
    const ws = new WebSocket(`${instance.url}/${TEST_ROOM}?token=${TEST_TOKEN}`);
    sockets.push(ws);
    return ws;
  }

  function holdLoad() {
    const entered = deferred();
    const release = deferred();
    heldLoads.push(release);
    const afterSubscribe = async () => {
      entered.resolve();
      await release.promise;
    };
    return { entered, release, afterSubscribe };
  }

  it("gives a client on B the text written on A and applies what it sent during the load", async () => {
    const load = holdLoad();
    const a = await start();
    const b = await start({ redis: { testHooks: { afterSubscribe: load.afterSubscribe } } });
    const onA = connect(a);
    onA.doc.getText("monaco").insert(0, "written on A é😀 ");
    await vi.waitFor(() =>
      expect(textOf(a.server.registry.findDoc(TEST_ROOM))).toBe("written on A é😀 "),
    );
    const updateArrived = nextUpdateMessage(b);

    const onB = connect(b);
    await load.entered.promise;
    await vi.waitFor(() => expect(onB.provider.wsconnected).toBe(true));
    onB.doc.getText("monaco").insert(0, "sent during load ");
    await updateArrived;
    load.release.resolve();

    await vi.waitFor(() => {
      expect(textOf(onB.doc)).toContain("written on A é😀 ");
      expect(textOf(onA.doc)).toContain("sent during load ");
    });
  });

  it("shares awareness across instances and removes a vanished instance's states", async () => {
    const a = await start();
    const b = await start({ redis: { tuning: { awarenessTimeoutMs: 150 } } });
    const onA = connect(a);
    const onB = connect(b);
    onA.provider.awareness.setLocalStateField("user", { name: "Ana é" });
    await vi.waitFor(() => expect(userNames(onB)).toContain("Ana é"));

    const ghostDoc = new Y.Doc();
    const ghost = new awarenessProtocol.Awareness(ghostDoc);
    ghost.setLocalStateField("user", { name: "Ghost" });
    const update = awarenessProtocol.encodeAwarenessUpdate(ghost, [ghostDoc.clientID]);
    ghost.destroy();
    ghostDoc.destroy();
    const frame = encodeFrame(FrameKind.Awareness, newInstanceId(), update);
    await inspector.command.publish(awarenessChannel(keyPrefix, TEST_ROOM), frame);

    await vi.waitFor(() => expect(userNames(onB)).toContain("Ghost"));
    await vi.waitFor(() => expect(userNames(onB)).not.toContain("Ghost"));
  });

  it("closes a connection with the retry code when Redis can't load the doc", async () => {
    proxy = await startRedisProxy(redis.url);
    const b = await start({ redisUrl: proxy.url, commandTimeoutMs: 200 });
    proxy.pause();

    expect(await closeCode(connectRaw(b))).toBe(YJS_CLOSE_TRY_AGAIN);
    expect(logs.byEvent("yjs_connection_rejected")).toEqual([
      expect.objectContaining({ reason: "document_unavailable", doc_reason: "load_failed" }),
    ]);
    expect(b.server.registry.docCount()).toBe(0);

    proxy.resume();
    const client = connect(b);
    await vi.waitFor(() => expect(client.provider.synced).toBe(true), { timeout: 3_000 });
  });

  it("closes a socket that sends too much while the doc loads", async () => {
    const load = holdLoad();
    const b = await start({ redis: { testHooks: { afterSubscribe: load.afterSubscribe } } });
    const ws = connectRaw(b);
    const closed = closeCode(ws);
    await new Promise((resolve) => ws.once("open", resolve));
    await load.entered.promise;

    for (let sent = 0; sent < 100; sent += 1) ws.send(Uint8Array.from([MESSAGE_SYNC, 0, 0]));

    expect(await closed).toBe(YJS_CLOSE_LOAD_BUFFER_FULL);
    load.release.resolve();
    await vi.waitFor(() => expect(b.server.registry.inspect().connections).toBe(0));
    expect(logs.byEvent("yjs_message_rejected")).toEqual([
      expect.objectContaining({ reason: "load_buffer_full" }),
    ]);
  });

  it("shares one load between a socket, a reader and a lease that arrive together", async () => {
    const load = holdLoad();
    let loads = 0;
    const afterSubscribe = async () => {
      loads += 1;
      await load.afterSubscribe();
    };
    const b = await start({ redis: { testHooks: { afterSubscribe } } });
    const client = connect(b);
    await load.entered.promise;
    const reading = b.server.registry.loadDoc(TEST_ROOM);
    const retaining = b.server.registry.retainDoc(TEST_ROOM);

    load.release.resolve();
    const [doc, lease] = await Promise.all([reading, retaining]);
    await vi.waitFor(() => expect(client.provider.synced).toBe(true));

    expect(loads).toBe(1);
    expect(lease.doc).toBe(doc);
    expect(b.server.registry.inspect()).toMatchObject({ docs: 1, connections: 1, leases: 1 });
    lease.release();
  });

  it("saves the doc when the last local client leaves", async () => {
    const tuning = { saveDebounceMs: 60_000, saveMaxDelayMs: 60_000 };
    const b = await start({ redis: { idleUnloadMs: 60_000, tuning } });
    const client = connect(b);
    await vi.waitFor(() => expect(client.provider.synced).toBe(true));
    client.doc.getText("monaco").insert(0, "saved on leave");
    await vi.waitFor(() =>
      expect(textOf(b.server.registry.findDoc(TEST_ROOM))).toBe("saved on leave"),
    );
    const key = snapshotKey(keyPrefix, TEST_ROOM);
    expect(await inspector.command.exists(key)).toBe(0);

    clients.splice(clients.indexOf(client), 1);
    client.destroy();

    await vi.waitFor(async () => expect(await inspector.command.exists(key)).toBe(1));
    expect(b.server.registry.docCount()).toBe(1);
  });
});
