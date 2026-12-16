import type { InterviewerHistoryPayload, Problem, RoomState } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRoomBus } from "../../lib/roomBus.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import type { Room } from "../../models/Room.js";
import {
  generatedScorecard,
  message,
  storedState,
} from "../../services/interviewer/__tests__/interviewerFixtures.js";
import {
  createInterviewerBackend,
  type InterviewerBackend,
} from "../../services/interviewer/createInterviewers.js";
import type { StoredInterviewerState } from "../../services/interviewer/interviewerState.js";
import type { InterviewerStore } from "../../services/interviewer/interviewerStore.js";
import {
  createRedisInterviewerStore,
  interviewerStateKey,
} from "../../services/interviewer/redisInterviewerStore.js";
import { setupSocketIO } from "../../ws/socketio.js";
import { type CapturedLogs, createCapturingLogger } from "../helpers/logCaptureHelper.js";
import { connectTestClients, deleteKeysUnder } from "../helpers/redisRoomStoreFixtures.js";
import { describeWithRedis } from "../helpers/redisTestHelper.js";
import { createRoomHandle, type RoomHandle } from "../helpers/roomHandle.js";
import { createTestClient, createTestServer, waitForEvent } from "../helpers/socketTestHelper.js";

// d04-interviewer-rejoin: AC-M5a to AC-M5g and AC-XD8 on the server. A join sends the room's
// AI chat, phase and last scorecard to the joining socket only, when the stored state belongs
// to the room's current session, apart from the problem load (R-3, R-22).

const FIRST_ID = "00000000-0000-4000-8000-000000000001";
const SECOND_ID = "00000000-0000-4000-8000-000000000002";
const RUNNING = "session-running";

const mockFindProblemById = vi.hoisted(() => vi.fn());

vi.mock("@codeshare/db", () => ({
  testCaseRepository: {
    findVisible: vi.fn().mockResolvedValue([]),
    findByProblemId: vi.fn().mockResolvedValue([]),
  },
  boilerplateRepository: { findByProblemAndLanguage: vi.fn().mockResolvedValue(null) },
  problemRepository: { findById: mockFindProblemById, findAll: vi.fn().mockResolvedValue([]) },
  hintRepository: { findByProblemId: vi.fn().mockResolvedValue([]) },
}));

function problemRow(id: string): Problem {
  return {
    id,
    slug: `p-${id.slice(-1)}`,
    title: `Problem ${id.slice(-1)}`,
    difficulty: "easy",
    category: "Arrays & Hashing",
    description: "Description",
    constraints: [],
    solution: null,
    timeLimitMs: 5000,
    source: "curated",
    sourceUrl: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
}

// Long enough that no sweep starts a runner while a test runs, so the stored state is the seed.
const LEASE_TTL_MS = 60_000;

interface Joined {
  client: ClientSocket;
  sync: RoomState;
  histories: InterviewerHistoryPayload[];
  problemLoads: unknown[];
  /** Resolves after the join's last event could have arrived. */
  settled: Promise<void>;
}

interface Harness {
  room: RoomHandle;
  logs: CapturedLogs;
  join(): Promise<Joined>;
}

type StoreWrapper = (store: InterviewerStore) => InterviewerStore;

function registerHistoryTests(
  label: string,
  openBackend: () => Promise<{ backend: InterviewerBackend; close: () => Promise<void> }>,
): void {
  describe(`interviewer history on a join (${label})`, () => {
    const cleanups: Array<() => Promise<void>> = [];
    let backend: InterviewerBackend;
    let roomCode = "";

    afterEach(async () => {
      for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
    });

    async function open(
      arrange: (room: Room) => void,
      options: { wrap?: StoreWrapper } = {},
    ): Promise<Harness> {
      mockFindProblemById.mockImplementation((id: string) => Promise.resolve(problemRow(id)));
      const opened = await openBackend();
      backend = opened.backend;
      cleanups.push(opened.close);
      const roomStore = new MemoryRoomStore();
      const room = await createRoomHandle(roomStore, "interview");
      roomCode = room.roomCode;
      await room.edit(arrange);
      const logs = createCapturingLogger();
      const server = await createTestServer();
      cleanups.push(server.cleanup);
      const store = options.wrap ? options.wrap(backend.store) : backend.store;
      const { interviewers } = setupSocketIO(server.io, logs.logger, {
        roomStore,
        openaiComplete: vi.fn().mockResolvedValue("{}"),
        enableInterviewer: true,
        interviewerEvaluationIntervalMs: 60_000,
        interviewerBackend: { ...backend, store },
      });
      cleanups.push(async () => interviewers?.close());

      const join = async (): Promise<Joined> => {
        const client = createTestClient(server.port, room.roomCode);
        cleanups.push(async () => {
          client.disconnect();
        });
        await waitForEvent(client, "connect");
        const histories: InterviewerHistoryPayload[] = [];
        client.on(SocketEvents.INTERVIEWER_HISTORY, (payload: InterviewerHistoryPayload) => {
          histories.push(payload);
        });
        const problemLoads: unknown[] = [];
        client.on(SocketEvents.PROBLEM_LOADED, (payload: unknown) => problemLoads.push(payload));
        const syncP = waitForEvent<RoomState>(client, SocketEvents.ROOM_SYNC);
        client.emit(SocketEvents.USER_JOIN, { displayName: "Alice" });
        const sync = await syncP;
        const settled = new Promise<void>((resolve) => setTimeout(resolve, 150));
        return { client, sync, histories, problemLoads, settled };
      };
      return { room, logs, join };
    }

    async function seed(state: StoredInterviewerState): Promise<void> {
      await backend.store.acquireLease(roomCode, "seed");
      await backend.store.save(roomCode, "seed", state);
      await backend.store.releaseLease(roomCode, "seed");
    }

    /** An interview room with the AI on and a session running on the first problem. */
    function running(room: Room): void {
      room.problemId = FIRST_ID;
      room.interviewStartedAt = new Date();
      room.interviewerEnabled = true;
      room.interviewerSessionId = RUNNING;
    }

    async function openAndSeed(
      arrange: (room: Room) => void,
      state: StoredInterviewerState | null,
      options?: { wrap?: StoreWrapper },
    ): Promise<Harness> {
      const harness = await open(arrange, options);
      if (state) await seed(state);
      return harness;
    }

    it("sends the running session's chat, phase and last scorecard to the joining socket with the join's version (AC-M5a, AC-M5f)", async () => {
      const last = generatedScorecard("Earlier.").scorecard;
      const { join } = await openAndSeed(
        running,
        storedState({
          sessionId: RUNNING,
          phase: "coding",
          transcript: [message(0), message(1)],
          lastScorecard: last,
        }),
      );

      const joined = await join();
      await vi.waitFor(() => expect(joined.histories).toHaveLength(1));
      await joined.settled;

      expect(joined.histories).toHaveLength(1);
      const [history] = joined.histories;
      expect(history?.phase).toBe("coding");
      expect(history?.transcript.map((m) => m.id)).toEqual([message(0).id, message(1).id]);
      expect(history?.lastScorecard).toEqual(last);
      expect(history?.stateVersion).toBe(joined.sync.stateVersion);
    });

    it("sends nothing to the others in the room", async () => {
      const { join } = await openAndSeed(running, storedState({ sessionId: RUNNING }));
      const first = await join();
      await vi.waitFor(() => expect(first.histories).toHaveLength(1));

      const second = await join();
      await vi.waitFor(() => expect(second.histories).toHaveLength(1));
      await second.settled;

      expect(first.histories).toHaveLength(1);
    });

    it("sends no chat when the AI is off (AC-M5c)", async () => {
      const { join } = await openAndSeed(
        (room) => {
          running(room);
          room.interviewerEnabled = false;
          room.interviewerSessionId = null;
        },
        storedState({ sessionId: RUNNING }),
      );

      const joined = await join();
      await joined.settled;

      expect(joined.histories).toEqual([]);
    });

    it("still sends the chat and the scorecard after the session ended, as Interview complete (AC-M5b, AC-XD8)", async () => {
      const last = generatedScorecard("Done.").scorecard;
      const { join } = await openAndSeed(
        (room) => {
          running(room);
          room.interviewerSessionId = null;
          room.interviewerEndedProblemId = FIRST_ID;
        },
        storedState({
          sessionId: RUNNING,
          phase: "coding",
          armedProblemId: FIRST_ID,
          scorecard: { step: "announced" },
          lastScorecard: last,
        }),
      );

      const joined = await join();
      await vi.waitFor(() => expect(joined.histories).toHaveLength(1));

      expect(joined.sync.isInterviewerSessionEnded).toBe(true);
      expect(joined.histories[0]?.phase).toBe("wrapped");
      expect(joined.histories[0]?.transcript).toHaveLength(2);
      expect(joined.histories[0]?.lastScorecard).toEqual(last);
    });

    it("reads as Interview complete in the switch window, before the next session saves (AC-XD8)", async () => {
      const { join } = await openAndSeed(
        (room) => {
          running(room);
          room.problemId = SECOND_ID;
          room.interviewerSessionId = null;
          room.interviewerEndedProblemId = FIRST_ID;
        },
        storedState({
          sessionId: RUNNING,
          phase: "wrapped",
          armedProblemId: FIRST_ID,
          scorecard: { step: "announced" },
        }),
      );

      const joined = await join();
      await vi.waitFor(() => expect(joined.histories).toHaveLength(1));

      // The header rule of AC-XF1b reads these 2 fields with the phase.
      expect(joined.sync.isInterviewerSessionEnded).toBe(false);
      expect(joined.sync.isScorecardPending).toBe(false);
      expect(joined.histories[0]?.phase).toBe("wrapped");
    });

    it("reads as Interview complete while a scorecard is made", async () => {
      const { join } = await openAndSeed(
        (room) => {
          running(room);
          room.interviewerPendingScorecard = {
            id: "attempt",
            trigger: "session_end",
            startedAt: Date.now(),
          };
        },
        storedState({ sessionId: RUNNING, phase: "coding", scorecard: { step: "pending" } }),
      );

      const joined = await join();
      await vi.waitFor(() => expect(joined.histories).toHaveLength(1));

      expect(joined.histories[0]?.phase).toBe("wrapped");
    });

    it("never sends the chat or scorecard from before a Turn off, also after a later Start (AC-M5g)", async () => {
      // Turn off cleared the session; Start began a new one that hasn't saved yet.
      const { join } = await openAndSeed(
        (room) => {
          running(room);
          room.interviewerSessionId = "session-after-start";
          room.interviewerEndedProblemId = null;
        },
        storedState({
          sessionId: RUNNING,
          armedProblemId: FIRST_ID,
          scorecard: { step: "announced" },
          lastScorecard: generatedScorecard("Old.").scorecard,
        }),
      );

      const joined = await join();
      await joined.settled;

      expect(joined.histories).toEqual([]);
    });

    it("sends the chat when the problem can't be loaded, and when none is picked (AC-M5e)", async () => {
      const { join } = await openAndSeed(running, storedState({ sessionId: RUNNING }));
      mockFindProblemById.mockResolvedValue(null);

      const joined = await join();
      await vi.waitFor(() => expect(joined.histories).toHaveLength(1));
    });

    it("sends the chat with no problem picked", async () => {
      const { join } = await openAndSeed(
        (room) => {
          room.interviewerEnabled = true;
          room.interviewerSessionId = RUNNING;
        },
        storedState({ sessionId: RUNNING, phase: "awaiting_approach", transcript: [] }),
      );

      const joined = await join();
      await vi.waitFor(() => expect(joined.histories).toHaveLength(1));
      expect(joined.histories[0]?.phase).toBe("awaiting_approach");
    });

    it("logs a failed read and still completes the join with the room state and the problem (AC-M5e)", async () => {
      const { join, logs } = await openAndSeed(running, storedState({ sessionId: RUNNING }), {
        wrap: (store) => ({
          ...store,
          load: () => Promise.reject(new Error("store down")),
        }),
      });

      const joined = await join();
      await joined.settled;

      expect(joined.sync.problemId).toBe(FIRST_ID);
      expect(joined.problemLoads).toHaveLength(1);
      expect(joined.histories).toEqual([]);
      expect(logs.byEvent("room_hydration_interviewer_failed")).toHaveLength(1);
    });
  });
}

registerHistoryTests("memory store", async () => {
  const bus = createRoomBus({
    kind: "memory",
    keyPrefix: "",
    logger: createCapturingLogger().logger,
  });
  return {
    backend: createInterviewerBackend(
      { roomStoreKind: "memory" },
      { logger: createCapturingLogger().logger, bus, leaseTtlMs: LEASE_TTL_MS },
    ),
    close: async () => undefined,
  };
});

describeWithRedis("interviewer history on Redis", (redis) => {
  let keyPrefix = "";

  registerHistoryTests("Redis store", async () => {
    keyPrefix = redis.uniqueKeyPrefix();
    const opened = await connectTestClients(redis.url, { commandTimeoutMs: 1_000 });
    const bus = createRoomBus({
      kind: "memory",
      keyPrefix: "",
      logger: createCapturingLogger().logger,
    });
    return {
      backend: {
        bus,
        leaseTtlMs: LEASE_TTL_MS,
        store: createRedisInterviewerStore({
          client: opened.command,
          commandTimeoutMs: 1_000,
          keyPrefix,
          leaseTtlMs: LEASE_TTL_MS,
          stateTtlMs: 60_000,
        }),
      },
      close: async () => {
        await deleteKeysUnder(opened, keyPrefix);
        await opened.close();
      },
    };
  });

  describe("an invalid stored state", () => {
    const cleanups: Array<() => Promise<void>> = [];

    afterEach(async () => {
      for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
    });

    it("is logged, and the join still completes with the room state and the problem (AC-M5e)", async () => {
      mockFindProblemById.mockImplementation((id: string) => Promise.resolve(problemRow(id)));
      const prefix = redis.uniqueKeyPrefix();
      const opened = await connectTestClients(redis.url, { commandTimeoutMs: 1_000 });
      cleanups.push(async () => {
        await deleteKeysUnder(opened, prefix);
        await opened.close();
      });
      const roomStore = new MemoryRoomStore();
      const room = await createRoomHandle(roomStore, "interview");
      await room.edit((draft) => {
        draft.problemId = FIRST_ID;
        draft.interviewerEnabled = true;
        draft.interviewerSessionId = RUNNING;
      });
      await opened.command.set(interviewerStateKey(prefix, room.roomCode), "{not json");
      const logs = createCapturingLogger();
      const server = await createTestServer();
      cleanups.push(server.cleanup);
      const { interviewers } = setupSocketIO(server.io, logs.logger, {
        roomStore,
        openaiComplete: vi.fn().mockResolvedValue("{}"),
        enableInterviewer: true,
        interviewerBackend: {
          bus: createRoomBus({ kind: "memory", keyPrefix: "", logger: logs.logger }),
          leaseTtlMs: LEASE_TTL_MS,
          store: createRedisInterviewerStore({
            client: opened.command,
            commandTimeoutMs: 1_000,
            keyPrefix: prefix,
            leaseTtlMs: LEASE_TTL_MS,
            stateTtlMs: 60_000,
          }),
        },
      });
      cleanups.push(async () => interviewers?.close());
      const client = createTestClient(server.port, room.roomCode);
      cleanups.push(async () => {
        client.disconnect();
      });
      await waitForEvent(client, "connect");
      const histories: unknown[] = [];
      client.on(SocketEvents.INTERVIEWER_HISTORY, (payload: unknown) => histories.push(payload));
      const syncP = waitForEvent<RoomState>(client, SocketEvents.ROOM_SYNC);
      const loadedP = waitForEvent(client, SocketEvents.PROBLEM_LOADED);
      client.emit(SocketEvents.USER_JOIN, { displayName: "Alice" });

      const sync = await syncP;
      await loadedP;
      await vi.waitFor(() =>
        expect(logs.byEvent("room_hydration_interviewer_failed")).toHaveLength(1),
      );

      expect(sync.problemId).toBe(FIRST_ID);
      expect(histories).toEqual([]);
    });
  });
});
