import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { createTestConfig } from "../../__tests__/helpers/configHelper.js";
import { createLogger } from "../../lib/logger.js";
import {
  createInstanceHeartbeat,
  createRoomStore,
  roomKeyTtlMs,
  roomOptionsFromConfig,
} from "../createRoomStore.js";
import { MemoryRoomStore } from "../MemoryRoomStore.js";
import { RedisRoomStore } from "../RedisRoomStore.js";
import { InstanceHeartbeat } from "../redisRoomStore/instanceHeartbeat.js";
import { ROOM_SCHEMA_VERSION } from "../roomSerialization.js";

const logger = createLogger("silent");
const INSTANCE_ID = "11111111-1111-4111-8111-111111111111";

function fakeRedis() {
  const commands: string[][] = [];
  return {
    commands,
    commandTimeoutMs: 100,
    command: Object.assign(new EventEmitter(), {
      sendCommand: async (command: string[]) => {
        commands.push(command);
        return 1;
      },
    }),
  };
}

const config = createTestConfig({
  REDIS_KEY_PREFIX: "app:",
  MAX_ACTIVE_ROOMS: 42,
  ROOM_IDLE_TTL_MS: 600_000,
  ROOM_SWEEP_INTERVAL_MS: 30_000,
  ROOM_MAX_SUBMISSIONS: 9,
  ROOM_MAX_IMPORTS: 4,
  ROOM_MAX_CUSTOM_TEST_CASES: 6,
  ROOM_GRACE_PERIOD_MS: 45_000,
});

describe("createRoomStore", () => {
  it("returns a memory store with the cap and room limits from config for STATE_STORE=memory", async () => {
    const store = createRoomStore(
      { ...config, STATE_STORE: "memory", MAX_ACTIVE_ROOMS: 1 },
      { logger },
    );
    expect(store).toBeInstanceOf(MemoryRoomStore);

    const room = await store.create("collaboration");

    expect(room).toMatchObject({
      submissionLimit: 9,
      importLimit: 4,
      customTestCaseLimit: 6,
      gracePeriodMs: 45_000,
    });
    await expect(store.create("collaboration")).rejects.toThrow();
  });

  it("returns a Redis store with the cap, TTL, prefix and room limits from config", async () => {
    const redis = fakeRedis();
    const store = createRoomStore({ ...config, STATE_STORE: "redis" }, { logger, redis });
    expect(store).toBeInstanceOf(RedisRoomStore);

    const room = await store.create("collaboration");

    const [command = []] = redis.commands;
    const [, , , roomKey, indexKey, code, version, schema, data, ttl, maxRooms] = command;
    expect([roomKey, indexKey, code, version, schema]).toEqual([
      `app:room:${room.roomCode}`,
      "app:room-index",
      room.roomCode,
      "0",
      String(ROOM_SCHEMA_VERSION),
    ]);
    expect([ttl, maxRooms]).toEqual([String(roomKeyTtlMs(config)), "42"]);
    expect(JSON.parse(data ?? "{}")).toMatchObject({
      submissionLimit: 9,
      importLimit: 4,
      customTestCaseLimit: 6,
      gracePeriodMs: 45_000,
    });
  });

  it("refuses STATE_STORE=redis without Redis clients", () => {
    expect(() => createRoomStore({ ...config, STATE_STORE: "redis" }, { logger })).toThrow();
  });
});

describe("room store settings from config", () => {
  it("keeps a room key longer than the idle limit plus one sweep", () => {
    expect(roomKeyTtlMs(config)).toBeGreaterThan(
      config.ROOM_IDLE_TTL_MS + config.ROOM_SWEEP_INTERVAL_MS,
    );
  });

  it("gives the stale lock limits a margin over the provider timeouts", () => {
    const options = roomOptionsFromConfig(config);

    expect(options.executionStaleMs).toBeGreaterThan(config.JUDGE0_REQUEST_TIMEOUT_MS);
    expect(options.hintStreamStaleMs).toBeGreaterThan(config.GROQ_REQUEST_TIMEOUT_MS);
  });
});

describe("createInstanceHeartbeat", () => {
  it("returns nothing for STATE_STORE=memory", () => {
    expect(
      createInstanceHeartbeat(
        { ...config, STATE_STORE: "memory" },
        { logger, instanceId: INSTANCE_ID },
      ),
    ).toBeUndefined();
  });

  it("returns a heartbeat for this instance id under the key prefix", async () => {
    const redis = fakeRedis();
    const heartbeat = createInstanceHeartbeat(
      { ...config, STATE_STORE: "redis" },
      { logger, redis, instanceId: INSTANCE_ID },
    );
    expect(heartbeat).toBeInstanceOf(InstanceHeartbeat);

    await heartbeat?.close();

    expect(redis.commands).toEqual([["DEL", `app:instance:${INSTANCE_ID}`]]);
  });
});
