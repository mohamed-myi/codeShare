import type {
  BoilerplateTemplate,
  Problem,
  ProblemDetail,
  RoomMode,
  TestCase,
} from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { vi } from "vitest";
import * as Y from "yjs";
import type { RateLimitConsumer } from "../../lib/ipRateLimiter.js";
import { createLogger } from "../../lib/logger.js";
import type { Room, SerializedRoom } from "../../models/Room.js";
import type { RoomStore } from "../../models/RoomStore.js";
import { type SocketIODeps, setupSocketIO } from "../../ws/socketio.js";
import { roomDocsFrom } from "./roomDocsHelper.js";
import { createTestClient, createTestServer, waitForEvent } from "./socketTestHelper.js";

export const OLD_PROBLEM_ID = "00000000-0000-4000-8000-000000000001";
export const NEW_PROBLEM_ID = "00000000-0000-4000-8000-000000000002";
export const LEETCODE_URL = "https://leetcode.com/problems/two-sum/";

export interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
}

export function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** IP limiter that allows everything and holds one bucket until `open` is called. */
export function createGatedIpLimiter(gatedBucket: string) {
  const gate = createDeferred<void>();
  const consume = vi.fn(async (bucket: string) => {
    if (bucket === gatedBucket) await gate.promise;
    return { allowed: true, retryAfterSeconds: 0 };
  });
  const limiter: RateLimitConsumer = { consume };
  return {
    limiter,
    open: () => gate.resolve(),
    gatedCalls: () => countCalls(consume, gatedBucket),
  };
}

function countCalls(consume: ReturnType<typeof vi.fn>, bucket: string): number {
  return consume.mock.calls.filter(([name]) => name === bucket).length;
}

export function makeProblem(id: string): Problem {
  return {
    id,
    slug: `problem-${id.slice(-2)}`,
    title: `Problem ${id.slice(-2)}`,
    difficulty: "easy",
    category: "Arrays & Hashing",
    description: "Given an array of integers...",
    constraints: [],
    solution: "Use a hash map.",
    timeLimitMs: 5000,
    source: "curated",
    sourceUrl: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
}

export function makeBoilerplate(problemId: string): BoilerplateTemplate {
  return {
    id: `bp-${problemId.slice(-2)}`,
    problemId,
    language: "python",
    template: `class Solution:  # ${problemId}\n    def twoSum(self, nums, target):\n        pass`,
    methodName: "twoSum",
    parameterNames: ["nums", "target"],
  };
}

export function makeVisibleCase(problemId: string): TestCase {
  return {
    id: `tc-${problemId.slice(-2)}`,
    problemId,
    input: { nums: [2, 7, 11, 15], target: 9 },
    expectedOutput: [0, 1],
    isVisible: true,
    orderIndex: 0,
  };
}

export function makeProblemDetail(id: string): ProblemDetail {
  return {
    ...makeProblem(id),
    visibleTestCases: [makeVisibleCase(id)],
    boilerplate: makeBoilerplate(id),
  };
}

/** Judge0 response that passes every case with [0, 1]. */
export function acceptedJudge0Response(harnessSource: string) {
  const nonce =
    harnessSource.match(/===HARNESS_RESULT_([a-f0-9]+)===/)?.[1] ??
    harnessSource.match(/_NONCE = "([a-f0-9]+)"/)?.[1] ??
    "unknown";
  const result = { index: 0, status: "ok", elapsed_ms: 10, got_json: [0, 1], got_repr: "[0, 1]" };
  const payload = JSON.stringify({ results: [result], userStdout: "" });
  return {
    stdout: `===HARNESS_RESULT_${nonce}===\n${payload}\n===END_HARNESS_RESULT_${nonce}===\n`,
    stderr: null,
    status: { id: 3, description: "Accepted" },
    time: "0.01",
    memory: 9000,
  };
}

/** Judge0 stub whose calls wait until `releaseAll`. */
export function createHeldJudge0() {
  const held: Array<() => void> = [];
  const submit = vi.fn(
    (source: string) =>
      new Promise<ReturnType<typeof acceptedJudge0Response>>((resolve) => {
        held.push(() => resolve(acceptedJudge0Response(source)));
      }),
  );
  const releaseAll = (): void => {
    for (const release of held.splice(0)) release();
  };
  const releaseFirst = (): void => held.shift()?.();
  return { submit, releaseAll, releaseFirst };
}

export interface StoreFixtureOptions {
  logger?: ReturnType<typeof createLogger>;
  store: RoomStore;
  // Creates the room. Defaults to the fixture store.
  createWith?: RoomStore;
  mode?: RoomMode;
  deps?: Omit<SocketIODeps, "roomStore" | "roomDocs">;
}

export interface StoreFixture {
  roomCode: string;
  doc: Y.Doc;
  /** A copy of the stored room. Read it again after each step. */
  room(): Promise<Room>;
  setRoom(mutate: (room: Room) => void): Promise<void>;
  /** A connected client that hasn't joined, so a test can listen before the join. */
  connect(): Promise<ClientSocket>;
  join(displayName: string): Promise<ClientSocket>;
  destroyRoom(): Promise<void>;
  cleanup(): Promise<void>;
}

export async function createStoreFixture(options: StoreFixtureOptions): Promise<StoreFixture> {
  const created = await (options.createWith ?? options.store).create(
    options.mode ?? "collaboration",
  );
  const roomCode = created.roomCode;
  const doc = new Y.Doc();
  const server = await createTestServer();
  const clients: ClientSocket[] = [];
  setupSocketIO(server.io, options.logger ?? createLogger("silent"), {
    ...options.deps,
    roomStore: options.store,
    roomDocs: roomDocsFrom((code) => (code === roomCode ? doc : undefined)),
  });

  const base = options.createWith ?? options.store;
  const room = async (): Promise<Room> => {
    const stored = await base.get(roomCode);
    if (!stored) throw new Error(`room ${roomCode} is gone`);
    return stored;
  };

  const connect = async (): Promise<ClientSocket> => {
    const client = createTestClient(server.port, roomCode);
    clients.push(client);
    await waitForEvent(client, "connect");
    return client;
  };

  return {
    roomCode,
    doc,
    room,
    setRoom: async (mutate) => {
      await base.update(roomCode, mutate);
    },
    connect,
    join: async (displayName) => {
      const client = await connect();
      const joined = waitForEvent(client, SocketEvents.USER_JOINED);
      client.emit(SocketEvents.USER_JOIN, { displayName });
      await joined;
      return client;
    },
    destroyRoom: async () => {
      await base.destroy(roomCode);
    },
    cleanup: async () => {
      for (const client of clients) client.disconnect();
      await base.destroy(roomCode);
      doc.destroy();
      await server.cleanup();
    },
  };
}

/** Collects every payload of one event on a client. */
export function collect<T>(client: ClientSocket, event: string): T[] {
  const payloads: T[] = [];
  client.on(event, (payload: T) => payloads.push(payload));
  return payloads;
}

/** Room state without the version, which every update bumps. */
export function stateWithoutVersion(room: Room): Omit<SerializedRoom, "version"> {
  const { version: _version, ...rest } = room.toJSON();
  return rest;
}
