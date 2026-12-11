import type { Hint, UserJoinedPayload } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import type { Server } from "socket.io";
import type { Socket as ClientSocket } from "socket.io-client";
import { expect } from "vitest";
import type { Deadline, DeadlineScheduler } from "../../lib/deadlines/deadline.js";
import type { RoomStore } from "../../models/RoomStore.js";
import { type SocketIODeps, setupSocketIO } from "../../ws/socketio.js";
import { HINT_PROBLEM_ID, withFailingUpdates } from "./hintTestHelper.js";
import type { CapturedLogs } from "./logCaptureHelper.js";
import { createTestClient, createTestServer, waitForEvent } from "./socketTestHelper.js";

export const CONSENT_MS = 300;
export const RETRY_MS = 20;
export const WAIT = { timeout: 5_000, interval: 10 };
// Above WAIT, so a slow step fails on its assertion instead of the test timeout.
export const SUITE = { timeout: 15_000 };

export interface RecordedRun {
  deadline: Deadline;
  outcome: "resolved" | "rejected";
  // Orders runs across instances.
  sequence: number;
}

let runSequence = 0;

/** Every instance's runs, in the order they ended. */
export function inRunOrder(runs: RecordedRun[]): RecordedRun[] {
  return [...runs].sort((left, right) => left.sequence - right.sequence);
}

/**
 * Checks the outcomes of 1 deadline: `leading`, then the run that acted.
 * A Node timer can fire a few ms early, so 1 extra run that only reschedules is allowed.
 */
export function expectRunsEndResolved(
  outcomes: Array<RecordedRun["outcome"]>,
  leading: Array<RecordedRun["outcome"]> = [],
): void {
  expect(outcomes.slice(0, leading.length)).toEqual(leading);
  expect([["resolved"], ["resolved", "resolved"]]).toContainEqual(outcomes.slice(leading.length));
}

/** A scheduler that records what was scheduled and how each handler run ended. */
export interface RecordingScheduler extends DeadlineScheduler {
  readonly scheduled: Deadline[];
  readonly runs: RecordedRun[];
  /** Called right before each handler run. */
  beforeRun?: (deadline: Deadline) => void;
}

export function recordingScheduler(inner: DeadlineScheduler): RecordingScheduler {
  const recording: RecordingScheduler = {
    scheduled: [],
    runs: [],
    schedule: (deadline) => {
      recording.scheduled.push(deadline);
      return inner.schedule(deadline);
    },
    cancel: (key) => inner.cancel(key),
    cancelRoom: (roomCode) => inner.cancelRoom(roomCode),
    stop: () => inner.stop(),
    start: (handler) =>
      inner.start(async (deadline) => {
        recording.beforeRun?.(deadline);
        try {
          await handler(deadline);
        } catch (error) {
          recording.runs.push({ deadline, outcome: "rejected", sequence: runSequence++ });
          throw error;
        }
        recording.runs.push({ deadline, outcome: "resolved", sequence: runSequence++ });
      }),
  };
  return recording;
}

/** One server instance. */
export interface DeadlineApp {
  readonly port: number;
  readonly store: RoomStore;
  readonly deadlines: RecordingScheduler;
  readonly logs: CapturedLogs;
  /** Makes this instance's next store updates reject. */
  failNextUpdates(count: number): void;
  /** Stops the scheduler and the server, like a process that died. Rooms and deadlines stay. */
  kill(): Promise<void>;
}

export interface SeatedClient {
  client: ClientSocket;
  joined: UserJoinedPayload;
}

export interface DeadlineSetup {
  /** Starts `count` instances on one store. The memory setup has only 1, returned each time. */
  start(count: number): Promise<DeadlineApp[]>;
  createRoom(options: { graceMs: number }): Promise<string>;
  join(app: DeadlineApp, roomCode: string, name: string, token?: string): Promise<SeatedClient>;
  readRoom(roomCode: string): ReturnType<RoomStore["get"]>;
  pendingDeadlines(): Promise<number>;
  /** Handler runs on every instance. */
  runs(): RecordedRun[];
  scheduled(): Deadline[];
  logEvents(event: string): Array<Record<string, unknown>>;
  close(): Promise<void>;
}

export interface DeadlineSetupKind {
  name: string;
  open(): Promise<DeadlineSetup>;
}

export interface AppParts {
  store: RoomStore;
  scheduler: DeadlineScheduler;
  logs: CapturedLogs;
  extraDeps?: Omit<SocketIODeps, "roomStore" | "deadlines">;
  /** Runs before any socket connects, as attaching an adapter must. */
  prepare?: (io: Server) => Promise<void>;
  /** Runs after the server closes, for what the instance owns. */
  release?: () => Promise<void>;
}

const STORED_HINT: Hint = {
  id: "hint-1",
  problemId: HINT_PROBLEM_ID,
  hintText: "Use a hash map",
  orderIndex: 1,
};

/** Starts a Socket.io server on the parts, with the scheduler started by setupSocketIO. */
export async function startApp(parts: AppParts): Promise<DeadlineApp & { close(): Promise<void> }> {
  const server = await createTestServer({ pingInterval: 600_000, pingTimeout: 600_000 });
  await parts.prepare?.(server.io);
  const failing = withFailingUpdates(parts.store);
  const deadlines = recordingScheduler(parts.scheduler);
  setupSocketIO(server.io, parts.logs.logger, {
    hintConsentMs: CONSENT_MS,
    hintCooldownMs: 0,
    findStoredHint: async () => STORED_HINT,
    ...parts.extraDeps,
    roomStore: failing.store,
    deadlines,
  });
  let isClosed = false;
  const close = async () => {
    if (isClosed) return;
    isClosed = true;
    await deadlines.stop();
    // Not server.cleanup(): its disconnectSockets() reaches every instance through the adapter.
    await new Promise<void>((resolve) => {
      server.io.close(() => resolve());
    });
    await parts.release?.();
  };
  return {
    port: server.port,
    store: failing.store,
    deadlines,
    logs: parts.logs,
    failNextUpdates: failing.failNextUpdates,
    kill: close,
    close,
  };
}

/** Rooms for these tests: a problem with hints and the given grace period. */
export async function createDeadlineRoom(store: RoomStore, graceMs: number): Promise<string> {
  const { roomCode } = await store.create("collaboration");
  await store.update(roomCode, (room) => {
    room.gracePeriodMs = graceMs;
    room.problemId = HINT_PROBLEM_ID;
    room.hintLimit = 2;
  });
  return roomCode;
}

/** Connects a client to `port` and joins it. Pushes it to `clients` for cleanup. */
export async function joinRoom(options: {
  port: number;
  roomCode: string;
  name: string;
  token?: string;
  clients: ClientSocket[];
}): Promise<SeatedClient> {
  const client = createTestClient(options.port, options.roomCode);
  options.clients.push(client);
  await waitForEvent(client, "connect");
  const joined = waitForEvent<UserJoinedPayload>(client, SocketEvents.USER_JOINED, {
    accept: (payload) => payload.reconnectToken !== "",
  });
  client.emit(SocketEvents.USER_JOIN, { displayName: options.name, reconnectToken: options.token });
  return { client, joined: await joined };
}
