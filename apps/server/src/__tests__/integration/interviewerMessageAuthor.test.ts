import type {
  InterviewerMessage,
  InterviewerStatePayload,
  ProblemDetail,
  RoomState,
} from "@codeshare/shared";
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
import { wrapStoreForPurity } from "../helpers/frozenStoreHelper.js";
import { roomDocsFrom } from "../helpers/roomDocsHelper.js";
import { createRoomHandle } from "../helpers/roomHandle.js";
import { createTestClient, createTestServer, waitForEvent } from "../helpers/socketTestHelper.js";

// AC-F41: every AI interviewer chat message carries its author's name, set by the server.
// AC-F76 (server half): every message carries the problem it belongs to, and the server keeps the
// full transcript across a problem change.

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

// The AI interviewer looks problems up in the database, not through ProblemService.
const mockFindById = vi.hoisted(() => vi.fn());

vi.mock("@codeshare/db", () => ({
  problemRepository: {
    findById: mockFindById,
    findAll: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock("../../services/ProblemService.js", () => ({
  problemService: {
    getById: mockGetById,
    list: vi.fn().mockResolvedValue([]),
  },
}));

const askResponse = JSON.stringify({
  action: "ask",
  message: "Why a nested loop?",
  lineRef: null,
});

const logger = createLogger("silent");

type Json = Record<string, unknown>;
type AuthoredMessage = InterviewerMessage & { authorName?: unknown; problemId?: unknown };

function collect<T>(client: ClientSocket, event: string): T[] {
  const received: T[] = [];
  client.on(event, (payload: T) => {
    received.push(payload);
  });
  return received;
}

async function waitUntil(check: () => boolean, timeoutMs = 3000): Promise<void> {
  await vi.waitFor(
    () => {
      if (!check()) throw new Error("not yet");
    },
    { timeout: timeoutMs, interval: 20 },
  );
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

describe("AI interviewer messages: author and problem", () => {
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

  async function setup(mode: "collaboration" | "interview", deps: Partial<SocketIODeps> = {}) {
    const store = wrapStoreForPurity(new MemoryRoomStore());
    const room = await createRoomHandle(store, mode);
    yjsDocs.set(room.roomCode, new Y.Doc());
    const server = await createTestServer();
    cleanup = server.cleanup;
    ({ interviewers } = setupSocketIO(server.io, logger, {
      roomDocs: roomDocsFrom((code) => yjsDocs.get(code)),
      roomStore: store,
      openaiComplete: vi.fn().mockResolvedValue(askResponse),
      enableInterviewer: true,
      interviewerEvaluationIntervalMs: 60_000,
      ...deps,
    }));
    return { server, room };
  }

  async function joinAs(port: number, roomCode: string, displayName: string) {
    const client = createTestClient(port, roomCode);
    clients.push(client);
    await waitForEvent(client, "connect");
    const messages = collect<AuthoredMessage>(client, SocketEvents.INTERVIEWER_MESSAGE);
    const states = collect<InterviewerStatePayload>(client, SocketEvents.INTERVIEWER_STATE);
    const joined = waitForEvent(client, SocketEvents.USER_JOINED);
    const synced = waitForEvent<RoomState>(client, SocketEvents.ROOM_SYNC);
    client.emit(SocketEvents.USER_JOIN, { displayName });
    await Promise.all([joined, synced]);
    return { client, messages, states };
  }

  async function pick(picker: ClientSocket, problemId: string) {
    const loaded = waitForEvent(picker, SocketEvents.PROBLEM_LOADED, {
      accept: (payload: Json) => (payload.problem as Json | undefined)?.id === problemId,
    });
    picker.emit(SocketEvents.PROBLEM_SELECT, { problemId });
    await loaded;
  }

  /** An interview room with Ivy (interviewer) and Cam (candidate), Two Sum picked, the AI on. */
  async function interviewWithAgent(deps: Partial<SocketIODeps> = {}) {
    const ctx = await setup("interview", deps);
    const ivy = await joinAs(ctx.server.port, ctx.room.roomCode, "Ivy");
    const cam = await joinAs(ctx.server.port, ctx.room.roomCode, "Cam");
    await pick(ivy.client, TWO_SUM_ID);
    ivy.client.emit(SocketEvents.INTERVIEWER_TOGGLE, { enabled: true });
    await waitUntil(() => cam.messages.some((m) => m.trigger === "session_start"));
    return { ...ctx, ivy, cam };
  }

  it("gives the AI's opening message a non-empty author name that isn't a person's", async () => {
    const { ivy, cam } = await interviewWithAgent();

    for (const person of [ivy, cam]) {
      const intro = person.messages.find((m) => m.trigger === "session_start");
      expect(intro?.role).toBe("interviewer");
      expect(isNonEmptyString(intro?.authorName)).toBe(true);
      expect(intro?.authorName).not.toBe("Ivy");
      expect(intro?.authorName).not.toBe("Cam");
    }
  });

  it("gives a candidate's message the candidate's display name as author", async () => {
    const { ivy, cam } = await interviewWithAgent();

    cam.client.emit(SocketEvents.INTERVIEWER_USER_MESSAGE, { text: "I'll sort first." });
    await waitUntil(() => ivy.messages.some((m) => m.role === "user"));

    const echo = ivy.messages.find((m) => m.role === "user");
    expect(echo).toMatchObject({ text: "I'll sort first.", authorName: "Cam" });
  });

  it("gives the AI's reply the same author name as its opening message", async () => {
    const { cam } = await interviewWithAgent();

    cam.client.emit(SocketEvents.INTERVIEWER_USER_MESSAGE, { text: "I'll sort first." });
    await waitUntil(() => cam.messages.some((m) => m.text === "Why a nested loop?"));

    const intro = cam.messages.find((m) => m.trigger === "session_start");
    const reply = cam.messages.find((m) => m.text === "Why a nested loop?");
    expect(reply?.role).toBe("interviewer");
    expect(isNonEmptyString(reply?.authorName)).toBe(true);
    expect(reply?.authorName).toBe(intro?.authorName);
  });

  it("ignores an author name the client sends and uses the sender's own name", async () => {
    const { ivy, cam } = await interviewWithAgent();

    cam.client.emit(SocketEvents.INTERVIEWER_USER_MESSAGE, {
      text: "I'll sort first.",
      authorName: "Ivy",
    });
    await waitUntil(() => ivy.messages.some((m) => m.role === "user"));

    expect(ivy.messages.find((m) => m.role === "user")?.authorName).toBe("Cam");
  });

  it("names each peer as the author of their own message in a Collaboration room", async () => {
    const ctx = await setup("collaboration");
    const alex = await joinAs(ctx.server.port, ctx.room.roomCode, "Alex");
    const blair = await joinAs(ctx.server.port, ctx.room.roomCode, "Blair");
    await pick(alex.client, TWO_SUM_ID);
    alex.client.emit(SocketEvents.INTERVIEWER_TOGGLE, { enabled: true });
    await waitUntil(() => blair.messages.some((m) => m.trigger === "session_start"));

    alex.client.emit(SocketEvents.INTERVIEWER_USER_MESSAGE, { text: "From Alex." });
    await waitUntil(() => blair.messages.some((m) => m.text === "From Alex."));
    blair.client.emit(SocketEvents.INTERVIEWER_USER_MESSAGE, { text: "From Blair." });
    await waitUntil(() => alex.messages.some((m) => m.text === "From Blair."));

    expect(blair.messages.find((m) => m.text === "From Alex.")?.authorName).toBe("Alex");
    expect(alex.messages.find((m) => m.text === "From Blair.")?.authorName).toBe("Blair");
  });

  it("tags every message with the room's current problem", async () => {
    const { ivy, cam } = await interviewWithAgent();

    cam.client.emit(SocketEvents.INTERVIEWER_USER_MESSAGE, { text: "I'll sort first." });
    await waitUntil(() => ivy.messages.some((m) => m.text === "Why a nested loop?"));

    expect(ivy.messages.length).toBeGreaterThanOrEqual(3);
    for (const message of ivy.messages) {
      expect(message.problemId).toBe(TWO_SUM_ID);
    }
  });

  it("sends the author and problem on each message of the transcript in the state", async () => {
    const { ivy, cam } = await interviewWithAgent();
    cam.client.emit(SocketEvents.INTERVIEWER_USER_MESSAGE, { text: "I'll sort first." });
    await waitUntil(() => ivy.messages.some((m) => m.text === "Why a nested loop?"));
    const before = ivy.states.length;

    // End interview sends the state with the kept transcript before the scorecard.
    ivy.client.emit(SocketEvents.INTERVIEWER_END);
    await waitUntil(() =>
      ivy.states.slice(before).some((s) => s.transcript.some((m) => m.role === "user")),
    );

    const state = ivy.states
      .slice(before)
      .filter((s) => s.transcript.some((m) => m.role === "user"))
      .at(-1);
    const transcript = (state?.transcript ?? []) as AuthoredMessage[];
    expect(transcript.find((m) => m.role === "user")?.authorName).toBe("Cam");
    for (const message of transcript) {
      expect(isNonEmptyString(message.authorName)).toBe(true);
      expect(message.problemId).toBe(TWO_SUM_ID);
    }
  });

  it("tags messages after a problem change with the new problem and keeps the earlier ones", async () => {
    const { ivy, cam } = await interviewWithAgent({ interviewerEvaluationIntervalMs: 50 });
    cam.client.emit(SocketEvents.INTERVIEWER_USER_MESSAGE, { text: "I'll sort first." });
    await waitUntil(() => cam.messages.some((m) => m.role === "user"));

    await pick(ivy.client, CONTAINS_DUPLICATE_ID);
    await waitUntil(
      () =>
        cam.messages.some(
          (m) => m.trigger === "session_start" && m.text.includes("Contains Duplicate"),
        ),
      5000,
    );

    const secondIntro = cam.messages.find(
      (m) => m.trigger === "session_start" && m.text.includes("Contains Duplicate"),
    );
    const firstIntro = cam.messages.find(
      (m) => m.trigger === "session_start" && m.text.includes("Two Sum"),
    );
    expect(secondIntro?.problemId).toBe(CONTAINS_DUPLICATE_ID);
    expect(firstIntro?.problemId).toBe(TWO_SUM_ID);
    expect(cam.messages.find((m) => m.role === "user")?.problemId).toBe(TWO_SUM_ID);

    // The state sent with the new opening keeps the earlier problem's messages.
    await waitUntil(() =>
      cam.states.some((s) => s.transcript.some((m) => m.text.includes("Contains Duplicate"))),
    );
    const state = cam.states
      .filter((s) => s.transcript.some((m) => m.text.includes("Contains Duplicate")))
      .at(-1);
    const transcript = (state?.transcript ?? []) as AuthoredMessage[];
    expect(transcript.some((m) => m.problemId === TWO_SUM_ID && m.role === "user")).toBe(true);
    expect(transcript.some((m) => m.problemId === CONTAINS_DUPLICATE_ID)).toBe(true);
  });
});
