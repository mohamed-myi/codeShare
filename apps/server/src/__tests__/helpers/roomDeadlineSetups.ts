import type { Socket as ClientSocket } from "socket.io-client";
import {
  pendingDeadlines,
  schedulerOnClients,
} from "../../lib/deadlines/__tests__/redisDeadlineTestHelpers.js";
import { MemoryDeadlineScheduler } from "../../lib/deadlines/memoryDeadlineScheduler.js";
import { attachRedisAdapter } from "../../lib/redis/socketIoAdapter.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import { wrapStoreForPurity } from "./frozenStoreHelper.js";
import { createCapturingLogger } from "./logCaptureHelper.js";
import {
  connectTestClients,
  deleteKeysUnder,
  makeRedisRoomStore,
} from "./redisRoomStoreFixtures.js";
import type { RedisTestContext } from "./redisTestHelper.js";
import {
  createDeadlineRoom,
  type DeadlineApp,
  type DeadlineSetup,
  type DeadlineSetupKind,
  inRunOrder,
  joinRoom,
  RETRY_MS,
  startApp,
} from "./roomDeadlineHarness.js";
import { withRoomDestroyEvents } from "./roomDestroyEvents.js";

type OwnedApp = DeadlineApp & { close(): Promise<void> };

/** 1 instance on a MemoryRoomStore that checks mutator purity. */
export const memoryDeadlineSetup: DeadlineSetupKind = {
  name: "memory",
  open: async (): Promise<DeadlineSetup> => {
    const logs = createCapturingLogger();
    const scheduler = new MemoryDeadlineScheduler({
      logger: logs.logger,
      retry: { baseDelayMs: RETRY_MS },
    });
    const { store, onRoomDestroy } = withRoomDestroyEvents(
      wrapStoreForPurity(new MemoryRoomStore()),
    );
    const app = await startApp({ store, scheduler, logs, extraDeps: { onRoomDestroy } });
    const clients: ClientSocket[] = [];
    return {
      start: async (count) => Array.from({ length: count }, () => app),
      createRoom: ({ graceMs }) => createDeadlineRoom(app.store, graceMs),
      join: (target, roomCode, name, token) =>
        joinRoom({ port: target.port, roomCode, name, token, clients }),
      readRoom: (roomCode) => store.get(roomCode),
      pendingDeadlines: async () => scheduler.pendingCount(),
      runs: () => app.deadlines.runs,
      scheduled: () => app.deadlines.scheduled,
      logEvents: (event) => logs.byEvent(event),
      close: async () => {
        for (const client of clients) client.disconnect();
        await app.close();
      },
    };
  },
};

/** Instances that share one Redis, each with its own clients, adapter, store and scheduler. */
export function redisDeadlineSetup(redis: RedisTestContext): DeadlineSetupKind {
  return {
    name: "redis",
    open: async (): Promise<DeadlineSetup> => {
      const keyPrefix = redis.uniqueKeyPrefix();
      const inspector = await connectTestClients(redis.url);
      const inspectorStore = makeRedisRoomStore(inspector, { keyPrefix });
      const apps: OwnedApp[] = [];
      const clients: ClientSocket[] = [];
      const startOne = async (): Promise<OwnedApp> => {
        const logs = createCapturingLogger();
        const own = await connectTestClients(redis.url, { logger: logs.logger });
        const { store, onRoomDestroy } = withRoomDestroyEvents(
          makeRedisRoomStore(own, { keyPrefix }),
        );
        const app = await startApp({
          store,
          extraDeps: { onRoomDestroy },
          scheduler: schedulerOnClients({
            clients: own,
            keyPrefix,
            logger: logs.logger,
            // Room handlers make store calls, so give them room under a loaded test run.
            overrides: { handlerTimeoutMs: 2_000, visibilityTimeoutMs: 4_000 },
          }),
          logs,
          prepare: (io) => attachRedisAdapter(io, { clients: own, keyPrefix, logger: logs.logger }),
          release: () => own.close(),
        });
        apps.push(app);
        return app;
      };
      return {
        start: async (count) => {
          const started: OwnedApp[] = [];
          for (let index = 0; index < count; index += 1) started.push(await startOne());
          return started;
        },
        createRoom: ({ graceMs }) => createDeadlineRoom(inspectorStore, graceMs),
        join: (target, roomCode, name, token) =>
          joinRoom({ port: target.port, roomCode, name, token, clients }),
        readRoom: (roomCode) => inspectorStore.get(roomCode),
        pendingDeadlines: () => pendingDeadlines(inspector, keyPrefix),
        runs: () => inRunOrder(apps.flatMap((app) => app.deadlines.runs)),
        scheduled: () => apps.flatMap((app) => app.deadlines.scheduled),
        logEvents: (event) => apps.flatMap((app) => app.logs.byEvent(event)),
        close: async () => {
          for (const client of clients) client.disconnect();
          for (const app of apps) await app.close();
          await deleteKeysUnder(inspector, keyPrefix);
          await inspector.close();
        },
      };
    },
  };
}
