import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Config } from "../../config.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import { roomManager } from "../../models/RoomManager.js";
import type { RoomStore } from "../../models/RoomStore.js";
import { registerRateLimit } from "../../plugins/rateLimit.js";
import { healthRoutes } from "../../routes/health.js";
import { roomRoutes } from "../../routes/rooms.js";
import { createTestConfig } from "../helpers/configHelper.js";

async function buildApp(
  configOverrides?: Partial<Config>,
  roomStore: RoomStore = new MemoryRoomStore(),
) {
  const app = Fastify();
  const config = createTestConfig(configOverrides);
  await registerRateLimit(app, { config });
  app.register(roomRoutes, { prefix: "/api", config, roomStore });
  app.register(healthRoutes);
  await app.ready();
  return app;
}

function _destroyAllRooms() {
  // getRoomCount tells us how many exist; iterate via creating/checking codes
  // Simpler: we track codes ourselves in each test
}

describe("POST /api/rooms", () => {
  const createdCodes: string[] = [];

  afterEach(() => {
    for (const code of createdCodes) {
      roomManager.destroyRoom(code);
    }
    createdCodes.length = 0;
  });

  it("returns 201 with roomCode matching /^[a-z2-7]{3}-[a-z2-7]{3}$/ for collaboration mode", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/rooms",
      payload: { mode: "collaboration", displayName: "Alice" },
    });

    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.roomCode).toMatch(/^[a-z2-7]{3}-[a-z2-7]{3}$/);
    createdCodes.push(body.roomCode);

    const room = roomManager.getRoom(body.roomCode);
    expect(room).toBeDefined();
    expect(room?.mode).toBe("collaboration");
  });

  it("returns 201 with roomCode for interview mode", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/rooms",
      payload: { mode: "interview", displayName: "Interviewer" },
    });

    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.roomCode).toMatch(/^[a-z2-7]{3}-[a-z2-7]{3}$/);
    createdCodes.push(body.roomCode);

    const room = roomManager.getRoom(body.roomCode);
    expect(room).toBeDefined();
    expect(room?.mode).toBe("interview");
  });

  it("returns 400 when mode is missing", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/rooms",
      payload: { displayName: "Alice" },
    });

    expect(res.statusCode).toBe(400);
    const body = res.json();
    expect(body.error).toBeDefined();
  });

  it("returns 400 when mode is invalid", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/rooms",
      payload: { mode: "deathmatch", displayName: "Alice" },
    });

    expect(res.statusCode).toBe(400);
  });

  it("returns 400 when displayName is missing", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/rooms",
      payload: { mode: "collaboration" },
    });

    expect(res.statusCode).toBe(400);
  });

  it("returns unique roomCodes on successive calls", async () => {
    const app = await buildApp();
    const codes = new Set<string>();

    for (let i = 0; i < 5; i++) {
      const res = await app.inject({
        method: "POST",
        url: "/api/rooms",
        payload: { mode: "collaboration", displayName: `Alice ${i}` },
      });
      const body = res.json();
      codes.add(body.roomCode);
      createdCodes.push(body.roomCode);
    }

    expect(codes.size).toBe(5);
  });

  it("rate limits room creation without applying the same limit to unrelated routes", async () => {
    const app = await buildApp({ RATE_LIMIT_ROOM_CREATE: 1 });

    const first = await app.inject({
      method: "POST",
      url: "/api/rooms",
      payload: { mode: "collaboration", displayName: "Alice" },
    });
    const { roomCode } = first.json();
    createdCodes.push(roomCode);

    const second = await app.inject({
      method: "POST",
      url: "/api/rooms",
      payload: { mode: "collaboration", displayName: "Bob" },
    });

    expect(second.statusCode).toBe(429);
    expect(second.headers["retry-after"]).toBeDefined();

    const health = await app.inject({
      method: "GET",
      url: "/api/health",
    });
    expect(health.statusCode).toBe(200);
  });
});

describe("GET /api/rooms/:roomCode", () => {
  const createdCodes: string[] = [];

  afterEach(() => {
    for (const code of createdCodes) {
      roomManager.destroyRoom(code);
    }
    createdCodes.length = 0;
  });

  it("returns { exists: true, mode, userCount, maxUsers } for existing room", async () => {
    const app = await buildApp();
    const createRes = await app.inject({
      method: "POST",
      url: "/api/rooms",
      payload: { mode: "collaboration", displayName: "Alice" },
    });
    const { roomCode } = createRes.json();
    createdCodes.push(roomCode);

    const res = await app.inject({
      method: "GET",
      url: `/api/rooms/${roomCode}`,
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.exists).toBe(true);
    expect(body.mode).toBe("collaboration");
    expect(body.userCount).toBe(0);
    expect(body.maxUsers).toBe(2);
  });

  it("returns { exists: false } for non-existent room", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/rooms/zzz-zzz",
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.exists).toBe(false);
  });

  it("room code lookup is case-insensitive", async () => {
    const app = await buildApp();
    const createRes = await app.inject({
      method: "POST",
      url: "/api/rooms",
      payload: { mode: "interview", displayName: "Interviewer" },
    });
    const { roomCode } = createRes.json();
    createdCodes.push(roomCode);

    const res = await app.inject({
      method: "GET",
      url: `/api/rooms/${roomCode.toUpperCase()}`,
    });

    const body = res.json();
    expect(body.exists).toBe(true);
    expect(body.mode).toBe("interview");
  });

  it("counts held reconnect slots as occupied during the grace period", async () => {
    const app = await buildApp();
    const createRes = await app.inject({
      method: "POST",
      url: "/api/rooms",
      payload: { mode: "collaboration", displayName: "Alice" },
    });
    const { roomCode } = createRes.json();
    createdCodes.push(roomCode);

    const room = roomManager.getRoom(roomCode);
    if (!room) throw new Error("Room not found");
    room.addUser("Alice", "peer", "socket-a");
    const disconnectedUser = room.addUser("Bob", "peer", "socket-b");
    disconnectedUser.connected = false;

    const res = await app.inject({
      method: "GET",
      url: `/api/rooms/${roomCode}`,
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().userCount).toBe(2);
  });
});

describe("GET /api/health", () => {
  const createdCodes: string[] = [];

  beforeEach(() => {
    roomManager.resetRooms();
  });

  afterEach(() => {
    for (const code of createdCodes) {
      roomManager.destroyRoom(code);
    }
    createdCodes.length = 0;
    roomManager.resetRooms();
  });

  it("returns roomCount reflecting active rooms", async () => {
    const app = await buildApp();

    const room1 = roomManager.createRoom("collaboration");
    const room2 = roomManager.createRoom("interview");
    createdCodes.push(room1.roomCode, room2.roomCode);

    const res = await app.inject({
      method: "GET",
      url: "/api/health",
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.roomCount).toBe(2);
    expect(typeof body.dbConnected).toBe("boolean");
  });

  it("returns roomCount 0 when no rooms exist", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/health",
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.roomCount).toBe(0);
  });
});

describe("room routes when the room store fails", () => {
  function failingStore(): RoomStore {
    const unavailable = () => Promise.reject(new Error("store unavailable"));
    return {
      create: unavailable,
      get: unavailable,
      update: unavailable,
      destroyIf: unavailable,
      destroy: unavailable,
      count: unavailable,
    };
  }

  it("answers 503 to room creation", async () => {
    const app = await buildApp(undefined, failingStore());
    const res = await app.inject({
      method: "POST",
      url: "/api/rooms",
      payload: { mode: "collaboration", displayName: "Alice" },
    });

    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: "Rooms are unavailable right now. Try again shortly." });
  });

  it("answers 503 to a room lookup", async () => {
    const app = await buildApp(undefined, failingStore());
    const res = await app.inject({ method: "GET", url: "/api/rooms/abc-def" });

    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: "Rooms are unavailable right now. Try again shortly." });
  });

  it("answers exists: false to a malformed room code without reading the store", async () => {
    const app = await buildApp(undefined, failingStore());
    const res = await app.inject({ method: "GET", url: "/api/rooms/not-a-room-code" });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ exists: false });
  });
});
