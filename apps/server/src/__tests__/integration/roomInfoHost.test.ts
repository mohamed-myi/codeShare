import Fastify from "fastify";
import { beforeEach, describe, expect, it } from "vitest";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import { Room } from "../../models/Room.js";
import type { RoomStore } from "../../models/RoomStore.js";
import { registerRateLimit } from "../../plugins/rateLimit.js";
import { roomRoutes } from "../../routes/rooms.js";
import { createTestConfig } from "../helpers/configHelper.js";

// AC-F18: the room stores the creator's display name, and the room info response returns it.

type Json = Record<string, unknown>;

let store: MemoryRoomStore;

beforeEach(() => {
  store = new MemoryRoomStore();
});

async function buildApp(roomStore: RoomStore = store) {
  const app = Fastify();
  const config = createTestConfig();
  await registerRateLimit(app, { config });
  app.register(roomRoutes, { prefix: "/api", config, roomStore });
  await app.ready();
  return app;
}

/** A store whose reads go through the stored-room serialization, as a shared store's do. */
function serializingStore(
  memory: MemoryRoomStore,
  edit: (json: Json) => Json = (j) => j,
): RoomStore {
  return new Proxy(memory, {
    get(target, prop) {
      if (prop === "get") {
        return async (code: string) => {
          const room = await target.get(code);
          if (!room) return room;
          const json = JSON.parse(JSON.stringify(room.toJSON())) as Json;
          return Room.fromJSON(edit(json) as Parameters<typeof Room.fromJSON>[0]);
        };
      }
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** Removes every stored key that names the host, as in a room stored before it was kept. */
function withoutHostKeys(json: Json): Json {
  return Object.fromEntries(Object.entries(json).filter(([key]) => !/host/i.test(key)));
}

async function createRoom(
  app: Awaited<ReturnType<typeof buildApp>>,
  mode: "collaboration" | "interview",
  displayName: string,
): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/api/rooms",
    payload: { mode, displayName },
  });
  expect(res.statusCode).toBe(201);
  return (res.json() as { roomCode: string }).roomCode;
}

describe("GET /api/rooms/:roomCode host name (AC-F18)", () => {
  it.each([
    "collaboration",
    "interview",
  ] as const)("returns the display name of the person who created a %s room", async (mode) => {
    const app = await buildApp();
    const roomCode = await createRoom(app, mode, "Alex");

    const res = await app.inject({ method: "GET", url: `/api/rooms/${roomCode}` });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ exists: true, mode, hostDisplayName: "Alex" });
  });

  it("returns the host name trimmed, as the create request validated it", async () => {
    const app = await buildApp();
    const roomCode = await createRoom(app, "collaboration", "  Alex  ");

    const res = await app.inject({ method: "GET", url: `/api/rooms/${roomCode}` });

    expect(res.json().hostDisplayName).toBe("Alex");
  });

  it("keeps the creator as host after other people join", async () => {
    const app = await buildApp();
    const roomCode = await createRoom(app, "collaboration", "Alex");
    await store.update(roomCode, (room) => {
      room.addUser("Blair", "peer", "socket-b");
    });

    const res = await app.inject({ method: "GET", url: `/api/rooms/${roomCode}` });

    expect(res.json().hostDisplayName).toBe("Alex");
  });

  it("returns each room's own host", async () => {
    const app = await buildApp();
    const first = await createRoom(app, "collaboration", "Alex");
    const second = await createRoom(app, "interview", "Blair");

    const [a, b] = await Promise.all([
      app.inject({ method: "GET", url: `/api/rooms/${first}` }),
      app.inject({ method: "GET", url: `/api/rooms/${second}` }),
    ]);

    expect(a.json().hostDisplayName).toBe("Alex");
    expect(b.json().hostDisplayName).toBe("Blair");
  });

  it("keeps the host name when the room is stored and read back (R-1)", async () => {
    const app = await buildApp(serializingStore(store));
    const roomCode = await createRoom(app, "collaboration", "Alex");

    const res = await app.inject({ method: "GET", url: `/api/rooms/${roomCode}` });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ exists: true, hostDisplayName: "Alex" });
  });

  it("reads a room stored before the host was kept as a room with no host name (R-1)", async () => {
    const app = await buildApp(serializingStore(store, withoutHostKeys));
    const roomCode = await createRoom(app, "collaboration", "Alex");
    const current = await buildApp(serializingStore(store));

    const old = await app.inject({ method: "GET", url: `/api/rooms/${roomCode}` });
    const kept = await current.inject({ method: "GET", url: `/api/rooms/${roomCode}` });

    expect(old.statusCode).toBe(200);
    expect(old.json().exists).toBe(true);
    expect(old.json().hostDisplayName ?? null).toBeNull();
    expect(kept.json().hostDisplayName).toBe("Alex");
  });

  it("returns no host name for a room created without one, and the name for one created with it", async () => {
    const app = await buildApp();
    const { roomCode: noHost } = await store.create("collaboration");
    const hosted = await createRoom(app, "collaboration", "Alex");

    const without = await app.inject({ method: "GET", url: `/api/rooms/${noHost}` });
    const withHost = await app.inject({ method: "GET", url: `/api/rooms/${hosted}` });

    expect(without.statusCode).toBe(200);
    expect(without.json().exists).toBe(true);
    expect(without.json().hostDisplayName ?? null).toBeNull();
    expect(withHost.json().hostDisplayName).toBe("Alex");
  });
});
