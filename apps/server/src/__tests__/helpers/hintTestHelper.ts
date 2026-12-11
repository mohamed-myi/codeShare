import type {
  EventRejectedPayload,
  HintDonePayload,
  HintPendingPayload,
  Problem,
  RoomState,
  UserJoinedPayload,
} from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import type { Logger } from "pino";
import type { Socket as ClientSocket } from "socket.io-client";
import { vi } from "vitest";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import type { Room } from "../../models/Room.js";
import type { RoomStore } from "../../models/RoomStore.js";
import { type SocketIODeps, setupSocketIO } from "../../ws/socketio.js";
import { wrapStoreForPurity } from "./frozenStoreHelper.js";
import { createTestClient, createTestServer, waitForEvent } from "./socketTestHelper.js";

export const HINT_PROBLEM_ID = "00000000-0000-4000-8000-000000000001";
export const OTHER_PROBLEM_ID = "00000000-0000-4000-8000-000000000002";

export const hintTestProblem: Problem = {
  id: HINT_PROBLEM_ID,
  slug: "two-sum",
  title: "Two Sum",
  difficulty: "easy",
  category: "Arrays & Hashing",
  description: "Given an array of integers...",
  constraints: ["2 <= nums.length <= 10^4"],
  solution: null,
  timeLimitMs: 5000,
  source: "curated",
  sourceUrl: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

export interface StoreVariant {
  name: string;
  makeStore: () => RoomStore;
}

/** Store setups the hint flow must work on. Each test reads state through the store. */
export const HINT_STORE_VARIANTS: StoreVariant[] = [
  { name: "purity-wrapped store", makeStore: () => wrapStoreForPurity(new MemoryRoomStore()) },
  { name: "memory store", makeStore: () => new MemoryRoomStore() },
  {
    name: "purity-wrapped store with latency",
    makeStore: () => withLatency(wrapStoreForPurity(new MemoryRoomStore()), 5),
  },
];

/** Delays every call, like a round trip to a shared store. */
export function withLatency(store: RoomStore, delayMs: number): RoomStore {
  const pause = () => new Promise<void>((resolve) => setTimeout(resolve, delayMs));
  return {
    create: (mode) => pause().then(() => store.create(mode)),
    get: (code) => pause().then(() => store.get(code)),
    update: (code, mutate) => pause().then(() => store.update(code, mutate)),
    destroyIf: (code, check) => pause().then(() => store.destroyIf(code, check)),
    destroy: (code) => pause().then(() => store.destroy(code)),
    count: () => pause().then(() => store.count()),
  };
}

/** A store whose next `update` calls reject, like an outage of a shared store. */
export function withFailingUpdates(store: RoomStore) {
  let failuresLeft = 0;
  let rejected = 0;
  const failing: RoomStore = {
    create: (mode) => store.create(mode),
    get: (code) => store.get(code),
    update: (code, mutate) => {
      if (failuresLeft > 0) {
        failuresLeft -= 1;
        rejected += 1;
        return Promise.reject(new Error("room store unavailable"));
      }
      return store.update(code, mutate);
    },
    destroyIf: (code, check) => store.destroyIf(code, check),
    destroy: (code) => store.destroy(code),
    count: () => store.count(),
  };
  return {
    store: failing,
    failNextUpdates: (count: number) => {
      failuresLeft = count;
    },
    rejectedUpdates: () => rejected,
  };
}

export interface HintUi {
  pending: boolean;
  streaming: boolean;
  // The id an approve or deny from this client would send.
  requestId: string | null;
  done: HintDonePayload[];
  errors: string[];
  denied: number;
  rejected: EventRejectedPayload[];
}

/** Follows the hint fields of the client reducer that lock the hint button. */
export function trackHintUi(client: ClientSocket): HintUi {
  const ui: HintUi = {
    pending: false,
    streaming: false,
    requestId: null,
    done: [],
    errors: [],
    denied: 0,
    rejected: [],
  };
  const unlock = () => {
    ui.pending = false;
    ui.streaming = false;
  };
  client.on(SocketEvents.ROOM_SYNC, (state: RoomState) => {
    ui.pending = state.pendingHintRequest !== null;
    ui.requestId = state.pendingHintRequest?.requestId ?? null;
    ui.streaming = state.hintStreamActive;
  });
  client.on(SocketEvents.HINT_PENDING, (payload: HintPendingPayload) => {
    ui.pending = true;
    ui.requestId = payload.requestId;
  });
  client.on(SocketEvents.HINT_CHUNK, () => {
    ui.streaming = true;
  });
  client.on(SocketEvents.HINT_DONE, (payload: HintDonePayload) => {
    ui.done.push(payload);
    unlock();
  });
  client.on(SocketEvents.HINT_DENIED, () => {
    ui.denied += 1;
    unlock();
  });
  client.on(SocketEvents.HINT_ERROR, (payload: { message: string }) => {
    ui.errors.push(payload.message);
    unlock();
  });
  client.on(SocketEvents.EVENT_REJECTED, (payload: EventRejectedPayload) => {
    ui.rejected.push(payload);
  });
  return ui;
}

export function isLocked(ui: HintUi): boolean {
  return ui.pending || ui.streaming;
}

/** `requester` asks and waits until `approver` sees the prompt. Returns the request id. */
export async function requestHint(
  requester: ClientSocket,
  approver: ClientSocket,
): Promise<string> {
  const pending = waitForEvent<HintPendingPayload>(approver, SocketEvents.HINT_PENDING);
  requester.emit(SocketEvents.HINT_REQUEST);
  return (await pending).requestId;
}

export interface HintRoomOptions {
  store: RoomStore;
  logger: Logger;
  userNames: string[];
  deps?: Omit<SocketIODeps, "roomStore">;
  arrange?: (room: Room) => void;
}

export interface HintRoom {
  roomCode: string;
  port: number;
  clients: ClientSocket[];
  joins: UserJoinedPayload[];
  userIds: string[];
  uis: HintUi[];
  /** A copy of the stored room. */
  readRoom: () => Promise<Room>;
  editRoom: (mutate: (room: Room) => void) => Promise<void>;
  destroyRoom: () => Promise<void>;
  cleanup: () => Promise<void>;
}

/** Creates a room on the given store, then connects and joins 1 client per name. */
export async function setupHintRoom(options: HintRoomOptions): Promise<HintRoom> {
  const { store } = options;
  const { roomCode } = await store.create("collaboration");
  await store.update(roomCode, (room) => {
    room.problemId = HINT_PROBLEM_ID;
    room.hintLimit = 2;
    options.arrange?.(room);
  });

  // Long pings, so tests that move fake time don't drop sockets.
  const server = await createTestServer({ pingInterval: 600_000, pingTimeout: 600_000 });
  setupSocketIO(server.io, options.logger, {
    hintCooldownMs: 0,
    ...options.deps,
    roomStore: options.store,
  });

  const clients: ClientSocket[] = [];
  const joins: UserJoinedPayload[] = [];
  const uis: HintUi[] = [];
  for (const name of options.userNames) {
    const client = createTestClient(server.port, roomCode);
    clients.push(client);
    await waitForEvent(client, "connect");
    const joined = waitForEvent<UserJoinedPayload>(client, SocketEvents.USER_JOINED);
    client.emit(SocketEvents.USER_JOIN, { displayName: name });
    joins.push(await joined);
    uis.push(trackHintUi(client));
  }

  return {
    roomCode,
    port: server.port,
    clients,
    joins,
    userIds: joins.map((join) => join.userId),
    uis,
    readRoom: async () => {
      const room = await store.get(roomCode);
      if (!room) throw new Error("room is gone");
      return room;
    },
    editRoom: async (mutate) => {
      const changed = await store.update(roomCode, (room) => {
        mutate(room);
        return true;
      });
      if (!changed) throw new Error("room is gone");
    },
    destroyRoom: async () => {
      await store.destroy(roomCode);
    },
    cleanup: async () => {
      for (const client of clients) client.disconnect();
      await store.destroy(roomCode);
      await server.cleanup();
    },
  };
}

/** A completion stream that waits for `release` before it yields. */
export function gatedStream(chunks: string[], failure?: Error) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  async function* stream(): AsyncGenerator<string> {
    await gate;
    for (const chunk of chunks) yield chunk;
    if (failure) throw failure;
  }
  return { stream, release };
}

/** Collects pending gates so a test can release them in the order it chooses. */
export function createGates<T>() {
  const pending: Array<(value: T) => void> = [];
  const wait = vi.fn(
    () =>
      new Promise<T>((resolve) => {
        pending.push(resolve);
      }),
  );
  const releaseNext = (value: T) => {
    const resolve = pending.shift();
    if (!resolve) throw new Error("no gate is waiting");
    resolve(value);
  };
  return { wait, releaseNext, waiting: () => pending.length };
}
