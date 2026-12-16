import type { ProblemDetail, RoomMode, RoomState } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { createLogger } from "../../lib/logger.js";
import { metricsRegistry } from "../../lib/metrics/registry.js";
import { globalCounters } from "../../lib/rateLimitCounters.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import type { InterviewerSupervisor } from "../../services/interviewer/InterviewerSupervisor.js";
import { type SocketIODeps, setupSocketIO } from "../../ws/socketio.js";
import { createDeferredCompletion } from "../helpers/deferredCompletion.js";
import { wrapStoreForPurity } from "../helpers/frozenStoreHelper.js";
import { roomDocsFrom } from "../helpers/roomDocsHelper.js";
import { createRoomHandle } from "../helpers/roomHandle.js";
import { createTestClient, createTestServer, waitForEvent } from "../helpers/socketTestHelper.js";

// AC-M16c, AC-L50a, AC-M17a and AC-M17b: the end and target events, and the AI interviewer
// after the end of an interview.

const TWO_SUM_ID = "00000000-0000-4000-8000-000000000001";
const CONTAINS_DUPLICATE_ID = "00000000-0000-4000-8000-000000000002";

const INTERVIEW_ENDED_EVENT = "interview:ended";
const TARGET_CHANGED_EVENT = "interview:target:changed";
const INTERVIEW_OVER = "The interview has ended.";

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

interface Received {
  event: string;
  payload: unknown;
}

function recordEvents(client: ClientSocket): Received[] {
  const received: Received[] = [];
  client.onAny((event: string, payload: unknown) => {
    received.push({ event, payload });
  });
  return received;
}

function named(received: Received[], event: string, from = 0): Json[] {
  return received
    .slice(from)
    .filter((r) => r.event === event)
    .map((r) => r.payload as Json);
}

async function waitForNamed(
  received: Received[],
  event: string,
  matches: (payload: Json) => boolean = () => true,
  from = 0,
  timeoutMs = 3000,
): Promise<Json> {
  let found: Json | undefined;
  await vi.waitFor(
    () => {
      const hit = named(received, event, from).find(matches);
      if (!hit) throw new Error(`no ${event} yet`);
      found = hit;
    },
    { timeout: timeoutMs, interval: 20 },
  );
  return found as Json;
}

function isErrorEvent(event: string): boolean {
  return event === SocketEvents.EVENT_REJECTED || event.endsWith(":error");
}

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

function greetings(received: Received[], from = 0): Json[] {
  return named(received, SocketEvents.INTERVIEWER_MESSAGE, from).filter(
    (message) => message.trigger === "session_start",
  );
}

describe("interview end and target events", () => {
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

  async function startedPair(deps: Partial<SocketIODeps> = {}) {
    const ctx = await interviewPair(deps);
    await pick(ctx.ivy.client, TWO_SUM_ID);
    await waitForNamed(
      ctx.ivy.received,
      SocketEvents.ROOM_SYNC,
      (p) => typeof p.interviewStartedAt === "string",
    );
    return ctx;
  }

  function aiDeps(openaiComplete: SocketIODeps["openaiComplete"]): Partial<SocketIODeps> {
    return {
      enableInterviewer: true,
      openaiComplete,
      interviewerEvaluationIntervalMs: 60_000,
    };
  }

  async function turnOnAi(person: { client: ClientSocket; received: Received[] }) {
    const from = person.received.length;
    person.client.emit(SocketEvents.INTERVIEWER_TOGGLE, { enabled: true });
    await waitForNamed(person.received, SocketEvents.INTERVIEWER_MESSAGE, () => true, from);
  }

  it("scores the last problem over the whole stopped interview after a switch", async () => {
    const { room, ivy } = await startedPair({
      ...aiDeps(vi.fn().mockResolvedValue(scorecardResponse)),
      interviewerEvaluationIntervalMs: 50,
    });
    await room.edit((stored) => {
      stored.interviewStartedAt = new Date(Date.now() - 300_000);
    });
    await turnOnAi(ivy);
    await pick(ivy.client, CONTAINS_DUPLICATE_ID);
    await waitForNamed(
      ivy.received,
      SocketEvents.INTERVIEWER_MESSAGE,
      (message) => message.problemId === CONTAINS_DUPLICATE_ID,
    );
    ivy.client.emit(SocketEvents.INTERVIEWER_END);
    const ready = await waitForNamed(ivy.received, SocketEvents.SCORECARD_READY);
    expect(ready).toMatchObject({
      problemTitle: "Contains Duplicate",
      problemCount: 2,
      durationMs: (await room.read()).interviewElapsedMs(),
    });
  });

  describe("interview:ended (AC-M16c)", () => {
    it("is sent once to both people when End stops the timer with the AI off", async () => {
      const { ivy, cam } = await startedPair();

      ivy.client.emit(SocketEvents.INTERVIEWER_END);

      const endSync = await waitForNamed(
        ivy.received,
        SocketEvents.ROOM_SYNC,
        (p) => typeof p.interviewEndedAt === "string",
      );
      for (const person of [ivy, cam]) {
        const ended = await waitForNamed(person.received, INTERVIEW_ENDED_EVENT);
        expect(ended.endedBy).toBe("Ivy");
        expect(ended.stateVersion).toBe(endSync.stateVersion);
      }
      await delay(200);
      expect(named(ivy.received, INTERVIEW_ENDED_EVENT)).toHaveLength(1);
      expect(named(cam.received, INTERVIEW_ENDED_EVENT)).toHaveLength(1);
    });

    it("is sent once to both people when End stops the timer with the AI on", async () => {
      const { ivy, cam } = await startedPair(aiDeps(vi.fn().mockResolvedValue(scorecardResponse)));
      await turnOnAi(ivy);

      ivy.client.emit(SocketEvents.INTERVIEWER_END);

      const endSync = await waitForNamed(
        ivy.received,
        SocketEvents.ROOM_SYNC,
        (p) => typeof p.interviewEndedAt === "string",
        0,
        5000,
      );
      for (const person of [ivy, cam]) {
        const ended = await waitForNamed(person.received, INTERVIEW_ENDED_EVENT);
        expect(ended).toMatchObject({ endedBy: "Ivy", stateVersion: endSync.stateVersion });
      }
      await waitForNamed(ivy.received, SocketEvents.SCORECARD_READY, () => true, 0, 5000);
      await delay(100);
      expect(named(ivy.received, INTERVIEW_ENDED_EVENT)).toHaveLength(1);
      expect(named(cam.received, INTERVIEW_ENDED_EVENT)).toHaveLength(1);
    });

    it("sends none for an End after the end", async () => {
      const { ivy, cam } = await startedPair();
      ivy.client.emit(SocketEvents.INTERVIEWER_END);
      await waitForNamed(cam.received, INTERVIEW_ENDED_EVENT);
      const from = ivy.received.length;

      ivy.client.emit(SocketEvents.INTERVIEWER_END);

      await waitForError(ivy.received, from);
      await delay(150);
      expect(named(ivy.received, INTERVIEW_ENDED_EVENT)).toHaveLength(1);
      expect(named(cam.received, INTERVIEW_ENDED_EVENT)).toHaveLength(1);
    });

    it("sends none for an End refused because it came from the candidate", async () => {
      expect(SocketEvents).toHaveProperty("INTERVIEW_ENDED", INTERVIEW_ENDED_EVENT);
      const { room, ivy, cam } = await startedPair();
      const from = cam.received.length;

      cam.client.emit(SocketEvents.INTERVIEWER_END);

      await waitForError(cam.received, from);
      await delay(150);
      expect(named(ivy.received, INTERVIEW_ENDED_EVENT)).toHaveLength(0);
      expect(named(cam.received, INTERVIEW_ENDED_EVENT)).toHaveLength(0);
      expect((await room.read()).interviewEndedAt).toBeNull();
    });

    it("sends none for an End refused before the first pick", async () => {
      expect(SocketEvents).toHaveProperty("INTERVIEW_ENDED", INTERVIEW_ENDED_EVENT);
      const { ivy, cam } = await interviewPair();
      const from = ivy.received.length;

      ivy.client.emit(SocketEvents.INTERVIEWER_END);

      await waitForError(ivy.received, from);
      await delay(150);
      expect(named(ivy.received, INTERVIEW_ENDED_EVENT)).toHaveLength(0);
      expect(named(cam.received, INTERVIEW_ENDED_EVENT)).toHaveLength(0);
    });

    it("sends none for an End in a Collaboration room", async () => {
      expect(SocketEvents).toHaveProperty("INTERVIEW_ENDED", INTERVIEW_ENDED_EVENT);
      const ctx = await setup(
        "collaboration",
        aiDeps(vi.fn().mockResolvedValue(scorecardResponse)),
      );
      const alex = await joinAs(ctx.server.port, ctx.room.roomCode, "Alex");
      const blair = await joinAs(ctx.server.port, ctx.room.roomCode, "Blair");
      await pick(alex.client, TWO_SUM_ID);
      await turnOnAi(alex);

      alex.client.emit(SocketEvents.INTERVIEWER_END);

      await waitForNamed(alex.received, SocketEvents.SCORECARD_READY, () => true, 0, 5000);
      await delay(100);
      expect(named(alex.received, INTERVIEW_ENDED_EVENT)).toHaveLength(0);
      expect(named(blair.received, INTERVIEW_ENDED_EVENT)).toHaveLength(0);
    });
  });

  describe("interview:target:changed (AC-L50a)", () => {
    it("is sent once to the other person with the minutes, the name and the version", async () => {
      const { ivy, cam } = await startedPair();

      ivy.client.emit(SocketEvents.INTERVIEW_TARGET_SET, { minutes: 8 });

      const sync = await waitForNamed(
        cam.received,
        SocketEvents.ROOM_SYNC,
        (p) => p.interviewTargetMinutes === 8,
      );
      const changed = await waitForNamed(cam.received, TARGET_CHANGED_EVENT);
      expect(changed).toMatchObject({ minutes: 8, setBy: "Ivy", stateVersion: sync.stateVersion });
      await delay(200);
      expect(named(cam.received, TARGET_CHANGED_EVENT)).toHaveLength(1);
    });

    it("isn't sent to the person who set the target", async () => {
      const { ivy, cam } = await startedPair();

      ivy.client.emit(SocketEvents.INTERVIEW_TARGET_SET, { minutes: 30 });

      await waitForNamed(cam.received, TARGET_CHANGED_EVENT);
      await waitForNamed(
        ivy.received,
        SocketEvents.ROOM_SYNC,
        (p) => p.interviewTargetMinutes === 30,
      );
      await delay(200);
      expect(named(ivy.received, TARGET_CHANGED_EVENT)).toHaveLength(0);
    });

    it("is sent for a target set before the first pick", async () => {
      const { ivy, cam } = await interviewPair();

      ivy.client.emit(SocketEvents.INTERVIEW_TARGET_SET, { minutes: 20 });

      const changed = await waitForNamed(cam.received, TARGET_CHANGED_EVENT);
      expect(changed).toMatchObject({ minutes: 20, setBy: "Ivy" });
    });

    it.each([
      ["from the candidate", "cam", { minutes: 45 }],
      ["under 5 minutes", "ivy", { minutes: 4 }],
      ["fractional", "ivy", { minutes: 7.5 }],
      ["sent as text", "ivy", { minutes: "45" }],
    ] as const)("sends none for a target refused %s", async (_label, who, payload) => {
      expect(SocketEvents).toHaveProperty("INTERVIEW_TARGET_CHANGED", TARGET_CHANGED_EVENT);
      const pair = await startedPair();
      const sender = pair[who];
      const from = sender.received.length;

      sender.client.emit(SocketEvents.INTERVIEW_TARGET_SET, payload);

      await waitForError(sender.received, from);
      await delay(150);
      expect(named(pair.ivy.received, TARGET_CHANGED_EVENT)).toHaveLength(0);
      expect(named(pair.cam.received, TARGET_CHANGED_EVENT)).toHaveLength(0);
    });

    it("sends none for a target refused after the end", async () => {
      const { ivy, cam } = await startedPair();
      ivy.client.emit(SocketEvents.INTERVIEW_TARGET_SET, { minutes: 30 });
      await waitForNamed(cam.received, TARGET_CHANGED_EVENT);
      ivy.client.emit(SocketEvents.INTERVIEWER_END);
      await waitForNamed(
        ivy.received,
        SocketEvents.ROOM_SYNC,
        (p) => typeof p.interviewEndedAt === "string",
      );
      const from = ivy.received.length;

      ivy.client.emit(SocketEvents.INTERVIEW_TARGET_SET, { minutes: 60 });

      await waitForError(ivy.received, from);
      await delay(150);
      expect(named(cam.received, TARGET_CHANGED_EVENT)).toHaveLength(1);
      expect(named(ivy.received, TARGET_CHANGED_EVENT)).toHaveLength(0);
    });
  });

  describe("the AI interviewer after the end (AC-M17a, AC-M17b)", () => {
    it("refuses to turn the AI interviewer on after the end, and still turns it off", async () => {
      const { room, ivy, cam } = await startedPair(
        aiDeps(vi.fn().mockResolvedValue(scorecardResponse)),
      );
      await turnOnAi(ivy);
      ivy.client.emit(SocketEvents.INTERVIEWER_END);
      await waitForNamed(ivy.received, SocketEvents.SCORECARD_READY, () => true, 0, 5000);
      await vi.waitFor(async () => expect((await room.read()).interviewerSessionId).toBeNull());

      // Turning off still works after the end.
      ivy.client.emit(SocketEvents.INTERVIEWER_TOGGLE, { enabled: false });
      await waitForNamed(ivy.received, SocketEvents.INTERVIEWER_STATE, (p) => p.enabled === false);
      expect((await room.read()).interviewerEnabled).toBe(false);
      const from = ivy.received.length;
      const camFrom = cam.received.length;

      ivy.client.emit(SocketEvents.INTERVIEWER_TOGGLE, { enabled: true });

      const error = await waitForError(ivy.received, from);
      expect(error.event).toBe(SocketEvents.INTERVIEWER_ERROR);
      expect((error.payload as Json).message).toBe(INTERVIEW_OVER);
      await delay(200);
      expect((await room.read()).interviewerEnabled).toBe(false);
      expect(named(cam.received, SocketEvents.INTERVIEWER_MESSAGE, camFrom)).toHaveLength(0);
      expect(greetings(ivy.received, from)).toHaveLength(0);
      // A room with the AI off never reads as "session ended".
      expect((await room.read()).toSyncPayload().isInterviewerSessionEnded).toBe(false);
    });

    it("refuses to turn the AI interviewer on when it was never on before the end", async () => {
      const { room, ivy } = await startedPair(aiDeps(vi.fn().mockResolvedValue(scorecardResponse)));
      ivy.client.emit(SocketEvents.INTERVIEWER_END);
      await waitForNamed(
        ivy.received,
        SocketEvents.ROOM_SYNC,
        (p) => typeof p.interviewEndedAt === "string",
      );
      const from = ivy.received.length;

      ivy.client.emit(SocketEvents.INTERVIEWER_TOGGLE, { enabled: true });

      const error = await waitForError(ivy.received, from);
      expect((error.payload as Json).message).toBe(INTERVIEW_OVER);
      await delay(200);
      expect((await room.read()).interviewerEnabled).toBe(false);
      expect(named(ivy.received, SocketEvents.INTERVIEWER_MESSAGE, from)).toHaveLength(0);
    });

    it("starts no new AI session on a pick after the scorecard, and answers chat and End", async () => {
      const { room, ivy, cam } = await startedPair(
        aiDeps(vi.fn().mockResolvedValue(scorecardResponse)),
      );
      await turnOnAi(ivy);
      ivy.client.emit(SocketEvents.INTERVIEWER_END);
      await waitForNamed(ivy.received, SocketEvents.SCORECARD_READY, () => true, 0, 5000);
      await vi.waitFor(async () => expect((await room.read()).interviewerSessionId).toBeNull());
      const pickFrom = cam.received.length;

      await pick(ivy.client, CONTAINS_DUPLICATE_ID);

      const stored = await room.read();
      expect(stored.problemId).toBe(CONTAINS_DUPLICATE_ID);
      expect(stored.toSyncPayload().isInterviewerSessionEnded).toBe(true);
      // Any room state sent after the pick says so too.
      for (const sync of named(cam.received, SocketEvents.ROOM_SYNC, pickFrom)) {
        if (sync.problemId === CONTAINS_DUPLICATE_ID) {
          expect(sync.isInterviewerSessionEnded).toBe(true);
        }
      }
      expect(stored.interviewerEnabled).toBe(true);
      expect(stored.isInterviewerSessionEnded()).toBe(true);

      const camFrom = cam.received.length;
      cam.client.emit(SocketEvents.INTERVIEWER_USER_MESSAGE, { text: "Next one?" });
      const chatError = await waitForError(cam.received, camFrom);
      expect(chatError.event).toBe(SocketEvents.INTERVIEWER_ERROR);
      expect((chatError.payload as Json).message).toBe(INTERVIEW_OVER);

      const ivyFrom = ivy.received.length;
      ivy.client.emit(SocketEvents.INTERVIEWER_END);
      const endError = await waitForError(ivy.received, ivyFrom);
      expect(endError.event).toBe(SocketEvents.INTERVIEWER_ERROR);
      expect((endError.payload as Json).message).toBe(INTERVIEW_OVER);
      expect(greetings(cam.received, pickFrom)).toHaveLength(0);
    });

    it("tells a person who reloads after the end and a pick that the AI session ended", async () => {
      const { server, room, ivy, cam } = await startedPair(
        aiDeps(vi.fn().mockResolvedValue(scorecardResponse)),
      );
      await turnOnAi(ivy);
      ivy.client.emit(SocketEvents.INTERVIEWER_END);
      await waitForNamed(ivy.received, SocketEvents.SCORECARD_READY, () => true, 0, 5000);
      await vi.waitFor(async () => expect((await room.read()).interviewerSessionId).toBeNull());
      await pick(ivy.client, CONTAINS_DUPLICATE_ID);

      cam.client.disconnect();
      await vi.waitFor(async () => {
        const user = (await room.read()).users.find((u) => u.displayName === "Cam");
        expect(user?.connected).toBe(false);
      });

      const back = await joinAs(server.port, room.roomCode, "Cam", cam.reconnectToken);

      expect(back.state.problemId).toBe(CONTAINS_DUPLICATE_ID);
      expect(back.state.isInterviewerSessionEnded).toBe(true);
    });

    it("answers End with scorecard:pending while the scorecard compiles after the end", async () => {
      const llm = createDeferredCompletion();
      const { ivy } = await startedPair(aiDeps(llm.complete));
      await turnOnAi(ivy);
      ivy.client.emit(SocketEvents.INTERVIEWER_END);
      await vi.waitFor(() => expect(llm.complete).toHaveBeenCalledTimes(1));
      const from = ivy.received.length;

      ivy.client.emit(SocketEvents.INTERVIEWER_END);

      await waitForNamed(ivy.received, SocketEvents.SCORECARD_PENDING, () => true, from);
      expect(named(ivy.received, SocketEvents.INTERVIEWER_ERROR, from)).toHaveLength(0);
      llm.resolveAll(scorecardResponse);
      await waitForNamed(ivy.received, SocketEvents.SCORECARD_READY, () => true, 0, 5000);
      expect(named(ivy.received, INTERVIEW_ENDED_EVENT)).toHaveLength(1);
    });

    it("keeps the AI on its problem after a failed scorecard and a pick, and a retried End scores it", async () => {
      const complete = vi
        .fn()
        .mockRejectedValueOnce(new Error("model down"))
        .mockResolvedValue(scorecardResponse);
      const { room, ivy, cam } = await startedPair({
        enableInterviewer: true,
        openaiComplete: complete,
        // Ticks often, so a pick would reach the AI interviewer at once.
        interviewerEvaluationIntervalMs: 50,
      });
      await turnOnAi(ivy);
      const endFrom = ivy.received.length;
      ivy.client.emit(SocketEvents.INTERVIEWER_END);
      await waitForNamed(ivy.received, SocketEvents.INTERVIEWER_ERROR, () => true, endFrom, 5000);
      await vi.waitFor(async () => expect((await room.read()).pendingScorecard()).toBeNull());
      expect((await room.read()).interviewerSessionId).not.toBeNull();
      const pickFrom = cam.received.length;

      await pick(ivy.client, CONTAINS_DUPLICATE_ID);
      await delay(400);

      expect(greetings(cam.received, pickFrom)).toHaveLength(0);
      const camFrom = cam.received.length;
      const ivyFrom = ivy.received.length;
      cam.client.emit(SocketEvents.INTERVIEWER_USER_MESSAGE, { text: "Next problem?" });
      const refusal = await waitForError(cam.received, camFrom);
      expect((refusal.payload as Json).message).toBe(INTERVIEW_OVER);
      const retryFrom = ivy.received.length;
      ivy.client.emit(SocketEvents.INTERVIEWER_END);
      const ready = await waitForNamed(
        ivy.received,
        SocketEvents.SCORECARD_READY,
        () => true,
        retryFrom,
        5000,
      );
      expect(ready.problemTitle).toBe("Two Sum");
      expect(named(ivy.received, SocketEvents.INTERVIEWER_ERROR, ivyFrom)).toHaveLength(0);
      expect(greetings(cam.received, pickFrom)).toHaveLength(0);
    });
  });
});
