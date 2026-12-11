import { performance } from "node:perf_hooks";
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
  type YjsTestClient,
} from "../../__tests__/helpers/yjsInstanceHelper.js";
import { createGracefulShutdown, type ShutdownDeps } from "../../lib/gracefulShutdown.js";
import { connectRedisClients, type RedisClients } from "../../lib/redis/clients.js";
import { snapshotKey } from "../../lib/redis/yjsSnapshotStore.js";

const FORCE_TIMEOUT_MS = 10_000;

describeWithRedis("Graceful shutdown with shared Yjs docs", (redis) => {
  let logs: CapturedLogs;
  let keyPrefix: string;
  let inspector: RedisClients;
  let unhandled: ProcessFailureTracker;
  let client: YjsTestClient | undefined;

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
    client?.destroy();
    client = undefined;
    vi.restoreAllMocks();
    await inspector.close();
    await unhandled.settle();
    unhandled.dispose();
    expect(unhandled.failures).toEqual([]);
  });

  async function savedText(): Promise<string> {
    const binary = inspector.command.withTypeMapping({ [RESP_TYPES.BLOB_STRING]: Buffer });
    const state = await binary.hGet(snapshotKey(keyPrefix, TEST_ROOM), "state");
    const saved = new Y.Doc();
    if (state) Y.applyUpdate(saved, state);
    const text = textOf(saved);
    saved.destroy();
    return text;
  }

  it("saves a dirty doc and finishes while a client is still connected", async () => {
    const tuning = { saveDebounceMs: 60_000, saveMaxDelayMs: 60_000 };
    const instance = await startYjsInstance({
      redisUrl: redis.url,
      keyPrefix,
      logger: logs.logger,
      redis: { tuning },
    });
    const connected = connectYjsClient(instance.url);
    client = connected;
    await vi.waitFor(() => expect(connected.provider.synced).toBe(true));
    connected.doc.getText("monaco").insert(0, "saved at shutdown é");
    await vi.waitFor(() =>
      expect(textOf(instance.server.registry.findDoc(TEST_ROOM))).toBe("saved at shutdown é"),
    );
    const exit = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
    const { shutdown } = createGracefulShutdown({
      httpServer: instance.httpServer,
      io: { close: (done: () => void) => done() } as unknown as ShutdownDeps["io"],
      wss: instance.server.wss,
      logger: logs.logger,
      destroyAllDocs: () => instance.server.registry.close(),
      resetRooms: () => undefined,
      closePool: async () => undefined,
      closeRedis: () => instance.clients.close(),
      forceTimeoutMs: FORCE_TIMEOUT_MS,
    });

    const startedAt = performance.now();
    await shutdown();

    expect(performance.now() - startedAt).toBeLessThan(FORCE_TIMEOUT_MS / 4);
    expect(exit).not.toHaveBeenCalled();
    expect(logs.byEvent("graceful_shutdown_step_failed")).toEqual([]);
    expect(await savedText()).toBe("saved at shutdown é");
  });
});
