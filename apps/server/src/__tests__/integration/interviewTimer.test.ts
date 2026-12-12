import type { ProblemDetail, RoomMode, RoomState } from "@codeshare/shared";
import { interviewTimerStateSchema, SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { createLogger } from "../../lib/logger.js";
import { metricsRegistry } from "../../lib/metrics/registry.js";
import { globalCounters } from "../../lib/rateLimitCounters.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import { Room } from "../../models/Room.js";
import type { InterviewerSupervisor } from "../../services/interviewer/InterviewerSupervisor.js";
import { type SocketIODeps, setupSocketIO } from "../../ws/socketio.js";
import { wrapStoreForPurity } from "../helpers/frozenStoreHelper.js";
import { roomDocsFrom } from "../helpers/roomDocsHelper.js";
import { createRoomHandle, type RoomHandle } from "../helpers/roomHandle.js";
import { createTestClient, createTestServer, waitForEvent } from "../helpers/socketTestHelper.js";

const TWO_SUM_ID = "00000000-0000-4000-8000-000000000001";
const CONTAINS_DUPLICATE_ID = "00000000-0000-4000-8000-000000000002";

function problemDetail(id: string, slug: string, title: string): ProblemDetail {
  return {
    id,
    slug,
    title,
    difficulty: "easy",
    category: "Arrays & Hashing",
    description: `${title} description`,
    constraints: [],
    solution: null,
    timeLimitMs: 5000,
    source: "curated",
    sourceUrl: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    visibleTestCases: [],
    boilerplate: {
      id: `bp-${slug}`,
      problemId: id,
      language: "python",
      template: `def ${slug.replace("-", "_")}():\n    pass`,
      methodName: slug.replace("-", "_"),
      parameterNames: [],
    },
  };
}

const DETAILS: Record<string, ProblemDetail> = {
  [TWO_SUM_ID]: problemDetail(TWO_SUM_ID, "two-sum", "Two Sum"),
  [CONTAINS_DUPLICATE_ID]: problemDetail(
    CONTAINS_DUPLICATE_ID,
    "contains-duplicate",
    "Contains Duplicate",
  ),
};

const mockGetById = vi.hoisted(() => vi.fn());

vi.mock("../../services/ProblemService.js", () => ({
  problemService: {
    getById: mockGetById,
    list: vi.fn().mockResolvedValue([]),
  },
}));

// The AI interviewer looks problems up in the database, not through ProblemService.
const mockFindById = vi.hoisted(() => vi.fn());

vi.mock("@codeshare/db", () => ({
  problemRepository: {
    findById: mockFindById,
    findAll: vi.fn().mockResolvedValue([]),
  },
}));

const scorecardResponse = JSON.stringify({
  complexity: { score: 3, evidence: [] },
  codeQuality: { score: 3, evidence: [] },
  edgeCases: { score: 3, evidence: [] },
  communication: { score: 3, evidence: [] },
  summary: "Solid.",
  strengths: [],
  improvements: [],
});

const logger = createLogger("silent");

type Json = Record<string, unknown>;

interface Timer {
  interviewStartedAt: string | null;
  interviewEndedAt: string | null;
  interviewTargetMinutes: number | null;
  interviewElapsedMs: number | null | undefined;
}

function timerOf(state: unknown): Timer {
  const raw = state as Json;
  return {
    interviewStartedAt: raw.interviewStartedAt as string | null,
    interviewEndedAt: raw.interviewEndedAt as string | null,
    interviewTargetMinutes: raw.interviewTargetMinutes as number | null,
    interviewElapsedMs: raw.interviewElapsedMs as number | null | undefined,
  };
}

interface Received {
  event: string;
  payload: unknown;
}

/** Records every event a client gets, so a test can look for room state from any event. */
function recordEvents(client: ClientSocket): Received[] {
  const received: Received[] = [];
  client.onAny((event: string, payload: unknown) => {
    received.push({ event, payload });
  });
  return received;
}

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null;
}

/** Waits until a recorded event carries a payload that matches. */
async function waitForPayload(
  received: Received[],
  matches: (payload: Json) => boolean,
  timeoutMs = 3000,
): Promise<Json> {
  let found: Json | undefined;
  await vi.waitFor(
    () => {
      const hit = received.find((r) => isObject(r.payload) && matches(r.payload));
      if (!hit) throw new Error("no matching payload yet");
      found = hit.payload as Json;
    },
    { timeout: timeoutMs, interval: 20 },
  );
  return found as Json;
}

function isErrorEvent(event: string): boolean {
  return event === SocketEvents.EVENT_REJECTED || event.endsWith(":error");
}

/** Waits for an error event that answers a request: a rejection or any `*:error` event. */
async function waitForError(received: Received[], from: number, timeoutMs = 3000) {
  let found: Received | undefined;
  await vi.waitFor(
    () => {
      const hit = received.slice(from).find((r) => isErrorEvent(r.event));
      if (!hit) throw new Error("no error event yet");
      found = hit;
    },
    { timeout: timeoutMs, interval: 20 },
  );
  return found as Received;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("interview timer", () => {
  let cleanup: (() => Promise<void>) | undefined;
  let interviewers: InterviewerSupervisor | undefined;
  const clients: ClientSocket[] = [];
  const yjsDocs = new Map<string, Y.Doc>();

  beforeEach(async () => {
    await globalCounters.reset();
    metricsRegistry.reset();
    mockGetById.mockReset();
    mockGetById.mockImplementation((id: string) => Promise.resolve(DETAILS[id] ?? null));
    mockFindById.mockReset();
    mockFindById.mockImplementation((id: string) => Promise.resolve(DETAILS[id] ?? null));
  });

  afterEach(async () => {
    await interviewers?.close();
    interviewers = undefined;
    for (const c of clients) c.disconnect();
    clients.length = 0;
    for (const [, doc] of yjsDocs) doc.destroy();
    yjsDocs.clear();
    await cleanup?.();
    cleanup = undefined;
  });

  async function setup(mode: RoomMode, deps: Partial<SocketIODeps> = {}) {
    const store = wrapStoreForPurity(new MemoryRoomStore());
    const room = await createRoomHandle(store, mode);
    yjsDocs.set(room.roomCode, new Y.Doc());
    const server = await createTestServer();
    cleanup = server.cleanup;
    ({ interviewers } = setupSocketIO(server.io, logger, {
      roomDocs: roomDocsFrom((code) => yjsDocs.get(code)),
      roomStore: store,
      ...deps,
    }));
    return { server, room };
  }

  /** Connects and joins; returns the client, the join's room state and every later event. */
  async function joinAs(
    port: number,
    roomCode: string,
    displayName: string,
    reconnectToken?: string,
  ) {
    const client = createTestClient(port, roomCode);
    clients.push(client);
    await waitForEvent(client, "connect");
    const received = recordEvents(client);
    const joined = waitForEvent<Json>(client, SocketEvents.USER_JOINED, {
      accept: (payload: Json) => Boolean(payload.reconnectToken),
    });
    const synced = waitForEvent<RoomState>(client, SocketEvents.ROOM_SYNC);
    client.emit(SocketEvents.USER_JOIN, { displayName, reconnectToken });
    const [joinedPayload, state] = await Promise.all([joined, synced]);
    return { client, state, received, reconnectToken: joinedPayload.reconnectToken as string };
  }

  /** An interview room with the interviewer (first to join) and the candidate. */
  async function interviewPair(deps: Partial<SocketIODeps> = {}) {
    const ctx = await setup("interview", deps);
    const ivy = await joinAs(ctx.server.port, ctx.room.roomCode, "Ivy");
    const cam = await joinAs(ctx.server.port, ctx.room.roomCode, "Cam");
    expect((await ctx.room.read()).users.find((u) => u.displayName === "Ivy")?.role).toBe(
      "interviewer",
    );
    return { ...ctx, ivy, cam };
  }

  async function pick(picker: ClientSocket, problemId: string) {
    const loaded = waitForEvent(picker, SocketEvents.PROBLEM_LOADED, {
      accept: (payload: Json) => (payload.problem as Json | undefined)?.id === problemId,
    });
    picker.emit(SocketEvents.PROBLEM_SELECT, { problemId });
    await loaded;
  }

  async function storedTimer(room: RoomHandle): Promise<Timer> {
    return timerOf((await room.read()).toSyncPayload());
  }

  async function lateJoinTimer(
    port: number,
    room: RoomHandle,
    displayName: string,
    reconnectToken?: string,
  ) {
    const { state } = await joinAs(port, room.roomCode, displayName, reconnectToken);
    return timerOf(state);
  }

  /** An interview room where only the interviewer has joined and picked, so the candidate can join late. */
  async function startedSolo() {
    const ctx = await setup("interview");
    const ivy = await joinAs(ctx.server.port, ctx.room.roomCode, "Ivy");
    await pick(ivy.client, TWO_SUM_ID);
    await waitForPayload(ivy.received, (p) => typeof p.interviewStartedAt === "string");
    return { ...ctx, ivy };
  }

  async function startedPair(deps: Partial<SocketIODeps> = {}) {
    const ctx = await interviewPair(deps);
    await pick(ctx.ivy.client, TWO_SUM_ID);
    await waitForPayload(ctx.ivy.received, (p) => typeof p.interviewStartedAt === "string");
    return ctx;
  }

  describe("start", () => {
    it("sends a timer that hasn't started before the first pick", async () => {
      const { ivy, cam } = await interviewPair();

      for (const state of [ivy.state, cam.state]) {
        const timer = timerOf(state);
        expect(timer.interviewStartedAt).toBeNull();
        expect(timer.interviewEndedAt).toBeNull();
        expect(timer.interviewTargetMinutes).toBeNull();
        expect(timer.interviewElapsedMs ?? 0).toBe(0);
      }
    });

    it("starts at the first pick and sends the start to both people", async () => {
      const { room, ivy, cam } = await interviewPair();
      const before = Date.now();

      await pick(ivy.client, TWO_SUM_ID);

      for (const person of [ivy, cam]) {
        const payload = await waitForPayload(
          person.received,
          (p) => typeof p.interviewStartedAt === "string",
        );
        const startedAt = Date.parse(payload.interviewStartedAt as string);
        expect(startedAt).toBeGreaterThanOrEqual(before - 1000);
        expect(startedAt).toBeLessThanOrEqual(Date.now() + 1000);
      }
      const stored = await storedTimer(room);
      expect(stored.interviewStartedAt).not.toBeNull();
      expect(stored.interviewEndedAt).toBeNull();
    });

    it("keeps the first start across later picks", async () => {
      const { room, ivy } = await startedPair();
      const first = (await storedTimer(room)).interviewStartedAt;
      await delay(30);

      await pick(ivy.client, CONTAINS_DUPLICATE_ID);
      await pick(ivy.client, TWO_SUM_ID);

      expect((await storedTimer(room)).interviewStartedAt).toBe(first);
    });

    it("doesn't start in a Collaboration room", async () => {
      const ctx = await setup("collaboration");
      const alex = await joinAs(ctx.server.port, ctx.room.roomCode, "Alex");

      await pick(alex.client, TWO_SUM_ID);

      expect((await storedTimer(ctx.room)).interviewStartedAt).toBeNull();
      const late = await lateJoinTimer(ctx.server.port, ctx.room, "Blair");
      expect(late.interviewStartedAt).toBeNull();
    });

    it("keeps the start when the room is stored and loaded again", async () => {
      const { room } = await startedPair();
      const stored = await room.read();

      const reloaded = Room.fromJSON(JSON.parse(JSON.stringify(stored.toJSON())));

      const before = timerOf(stored.toSyncPayload());
      const after = timerOf(reloaded.toSyncPayload());
      expect(after.interviewStartedAt).toBe(before.interviewStartedAt);
      expect(after.interviewEndedAt).toBe(before.interviewEndedAt);
      expect(after.interviewTargetMinutes).toBe(before.interviewTargetMinutes);
    });
  });

  describe("elapsed time measured by the server", () => {
    it("sends a late joiner the elapsed time the server measured", async () => {
      const { server, room } = await startedSolo();
      await delay(300);

      const timer = await lateJoinTimer(server.port, room, "Cam");

      expect(timer.interviewStartedAt).not.toBeNull();
      expect(interviewTimerStateSchema.safeParse(timer).success).toBe(true);
      const sinceStart = Date.now() - Date.parse(timer.interviewStartedAt as string);
      expect(timer.interviewElapsedMs).toBeGreaterThanOrEqual(250);
      expect(timer.interviewElapsedMs).toBeLessThanOrEqual(sinceStart + 50);
    });

    it("sends a reloading person the elapsed time, not just the start", async () => {
      const { server, room, cam } = await startedPair();
      cam.client.disconnect();
      await vi.waitFor(async () => {
        const user = (await room.read()).users.find((u) => u.displayName === "Cam");
        expect(user?.connected).toBe(false);
      });
      await delay(200);

      const timer = await lateJoinTimer(server.port, room, "Cam", cam.reconnectToken);

      expect(timer.interviewElapsedMs).toBeGreaterThanOrEqual(150);
    });
  });

  describe("End interview", () => {
    it("stops the timer when the interviewer ends with the AI interviewer off", async () => {
      const { room, ivy, cam } = await startedPair();
      await delay(100);

      ivy.client.emit(SocketEvents.INTERVIEWER_END);

      for (const person of [ivy, cam]) {
        await waitForPayload(person.received, (p) => typeof p.interviewEndedAt === "string");
      }
      const stored = await storedTimer(room);
      expect(stored.interviewEndedAt).not.toBeNull();
      expect(Date.parse(stored.interviewEndedAt as string)).toBeGreaterThanOrEqual(
        Date.parse(stored.interviewStartedAt as string),
      );
    });

    it("freezes the elapsed time at the end", async () => {
      const { server, room, ivy } = await startedSolo();
      await delay(100);
      ivy.client.emit(SocketEvents.INTERVIEWER_END);
      await waitForPayload(ivy.received, (p) => typeof p.interviewEndedAt === "string");
      const first = await lateJoinTimer(server.port, room, "Cam");

      await delay(250);
      const second = timerOf((await room.read()).toSyncPayload());

      const span =
        Date.parse(first.interviewEndedAt as string) -
        Date.parse(first.interviewStartedAt as string);
      expect(first.interviewElapsedMs).toBeGreaterThanOrEqual(span - 5);
      expect(first.interviewElapsedMs).toBeLessThanOrEqual(span + 5);
      expect(second.interviewElapsedMs).toBe(first.interviewElapsedMs);
    });

    it("keeps the start and the end when the interviewer picks again after the end", async () => {
      const { room, ivy } = await startedPair();
      ivy.client.emit(SocketEvents.INTERVIEWER_END);
      await waitForPayload(ivy.received, (p) => typeof p.interviewEndedAt === "string");
      const ended = await storedTimer(room);

      await pick(ivy.client, CONTAINS_DUPLICATE_ID);

      const after = await storedTimer(room);
      expect(after.interviewStartedAt).toBe(ended.interviewStartedAt);
      expect(after.interviewEndedAt).toBe(ended.interviewEndedAt);
    });

    it("stops the timer when the interviewer ends with the AI interviewer on", async () => {
      const { room, ivy } = await startedPair({
        enableInterviewer: true,
        openaiComplete: vi.fn().mockResolvedValue(scorecardResponse),
        interviewerEvaluationIntervalMs: 60_000,
      });
      const intro = waitForEvent(ivy.client, SocketEvents.INTERVIEWER_MESSAGE);
      ivy.client.emit(SocketEvents.INTERVIEWER_TOGGLE, { enabled: true });
      await intro;

      ivy.client.emit(SocketEvents.INTERVIEWER_END);

      await waitForPayload(ivy.received, (p) => typeof p.interviewEndedAt === "string", 5000);
      expect((await storedTimer(room)).interviewEndedAt).not.toBeNull();
    });

    it("rejects End interview from the candidate and keeps the timer running", async () => {
      const { room, cam } = await startedPair();
      const from = cam.received.length;

      cam.client.emit(SocketEvents.INTERVIEWER_END);

      const error = await waitForError(cam.received, from);
      expect(isObject(error.payload)).toBe(true);
      expect((await storedTimer(room)).interviewEndedAt).toBeNull();
    });
  });

  describe("target", () => {
    it("lets the interviewer set a target that both people see", async () => {
      const { room, ivy, cam } = await startedPair();

      ivy.client.emit(SocketEvents.INTERVIEW_TARGET_SET, { minutes: 45 });

      for (const person of [ivy, cam]) {
        await waitForPayload(person.received, (p) => p.interviewTargetMinutes === 45);
      }
      expect((await storedTimer(room)).interviewTargetMinutes).toBe(45);
    });

    it("sends the target to a late joiner in room state", async () => {
      const { server, room, ivy } = await startedSolo();
      ivy.client.emit(SocketEvents.INTERVIEW_TARGET_SET, { minutes: 60 });
      await waitForPayload(ivy.received, (p) => p.interviewTargetMinutes === 60);

      const timer = await lateJoinTimer(server.port, room, "Cam");

      expect(timer.interviewTargetMinutes).toBe(60);
    });

    it("lets the interviewer change the target before the end", async () => {
      const { room, ivy } = await startedPair();
      ivy.client.emit(SocketEvents.INTERVIEW_TARGET_SET, { minutes: 30 });
      await waitForPayload(ivy.received, (p) => p.interviewTargetMinutes === 30);

      ivy.client.emit(SocketEvents.INTERVIEW_TARGET_SET, { minutes: 90 });

      await waitForPayload(ivy.received, (p) => p.interviewTargetMinutes === 90);
      expect((await storedTimer(room)).interviewTargetMinutes).toBe(90);
    });

    it("lets the interviewer set a target before the first pick", async () => {
      const { room, ivy } = await interviewPair();

      ivy.client.emit(SocketEvents.INTERVIEW_TARGET_SET, { minutes: 20 });

      await waitForPayload(ivy.received, (p) => p.interviewTargetMinutes === 20);
      const stored = await storedTimer(room);
      expect(stored.interviewTargetMinutes).toBe(20);
      expect(stored.interviewStartedAt).toBeNull();
    });

    it.each([5, 180])("accepts the boundary target of %i minutes", async (minutes) => {
      const { room, ivy } = await startedPair();

      ivy.client.emit(SocketEvents.INTERVIEW_TARGET_SET, { minutes });

      await waitForPayload(ivy.received, (p) => p.interviewTargetMinutes === minutes);
      expect((await storedTimer(room)).interviewTargetMinutes).toBe(minutes);
    });

    it("rejects a target from the candidate with an error event", async () => {
      const { room, cam } = await startedPair();
      const from = cam.received.length;

      cam.client.emit(SocketEvents.INTERVIEW_TARGET_SET, { minutes: 45 });

      const error = await waitForError(cam.received, from);
      expect(error.event).toBe(SocketEvents.EVENT_REJECTED);
      expect((error.payload as Json).event).toBe(SocketEvents.INTERVIEW_TARGET_SET);
      expect((await storedTimer(room)).interviewTargetMinutes).toBeNull();
    });

    it("rejects a target in a Collaboration room with an error event", async () => {
      const ctx = await setup("collaboration");
      const alex = await joinAs(ctx.server.port, ctx.room.roomCode, "Alex");
      await pick(alex.client, TWO_SUM_ID);
      const from = alex.received.length;

      alex.client.emit(SocketEvents.INTERVIEW_TARGET_SET, { minutes: 45 });

      await waitForError(alex.received, from);
      expect((await storedTimer(ctx.room)).interviewTargetMinutes).toBeNull();
    });

    it.each([
      ["under 5 minutes", { minutes: 4 }],
      ["over 180 minutes", { minutes: 181 }],
      ["fractional", { minutes: 30.5 }],
      ["sent as text", { minutes: "45" }],
      ["missing", {}],
      ["not an object", "45"],
    ])("rejects a target that is %s with an error event", async (_label, payload) => {
      const { room, ivy } = await startedPair();
      const from = ivy.received.length;

      ivy.client.emit(SocketEvents.INTERVIEW_TARGET_SET, payload);

      await waitForError(ivy.received, from);
      expect((await storedTimer(room)).interviewTargetMinutes).toBeNull();
    });

    it("rejects a target after the end with an error event and keeps the last target", async () => {
      const { room, ivy } = await startedPair();
      ivy.client.emit(SocketEvents.INTERVIEW_TARGET_SET, { minutes: 30 });
      await waitForPayload(ivy.received, (p) => p.interviewTargetMinutes === 30);
      ivy.client.emit(SocketEvents.INTERVIEWER_END);
      await waitForPayload(ivy.received, (p) => typeof p.interviewEndedAt === "string");
      const from = ivy.received.length;

      ivy.client.emit(SocketEvents.INTERVIEW_TARGET_SET, { minutes: 60 });

      await waitForError(ivy.received, from);
      expect((await storedTimer(room)).interviewTargetMinutes).toBe(30);
    });
  });
});
