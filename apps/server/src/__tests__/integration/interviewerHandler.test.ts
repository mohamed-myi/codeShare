import type { InterviewerMessage, InterviewerStatePayload, RoomState } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerInterviewerHandler } from "../../handlers/interviewerHandler.js";
import { IpRateLimiter, type RateLimitConsumer } from "../../lib/ipRateLimiter.js";
import { createLogger } from "../../lib/logger.js";
import { metricsRegistry } from "../../lib/metrics/registry.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import type { InterviewerSupervisor } from "../../services/interviewer/InterviewerSupervisor.js";
import { INTERVIEWER_ENDED } from "../../services/interviewer/interviewerRoom.js";
import { type SocketIODeps, setupSocketIO } from "../../ws/socketio.js";
import { createDeferredCompletion } from "../helpers/deferredCompletion.js";
import { wrapStoreForPurity } from "../helpers/frozenStoreHelper.js";
import { createRoomHandle } from "../helpers/roomHandle.js";
import { createTestClient, createTestServer, waitForEvent } from "../helpers/socketTestHelper.js";

const VALID_UUID = "00000000-0000-4000-8000-000000000001";

const mockFindProblemById = vi.hoisted(() =>
  vi.fn().mockResolvedValue({
    id: "00000000-0000-4000-8000-000000000001",
    slug: "two-sum",
    title: "Two Sum",
    difficulty: "easy",
    category: "arrays",
    description: "Find two numbers that add to target.",
    constraints: [],
    solution: null,
    timeLimitMs: 5000,
    source: "curated",
    sourceUrl: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }),
);

vi.mock("@codeshare/db", () => ({
  testCaseRepository: {
    findVisible: vi.fn().mockResolvedValue([]),
    findByProblemId: vi.fn().mockResolvedValue([]),
  },
  boilerplateRepository: {
    findByProblemAndLanguage: vi.fn().mockResolvedValue(null),
  },
  problemRepository: {
    findById: mockFindProblemById,
    findAll: vi.fn().mockResolvedValue([]),
  },
  hintRepository: {
    findByProblemId: vi.fn().mockResolvedValue([]),
  },
}));

const TRUSTED_PROXY_IPS = ["127.0.0.1", "::1", "::ffff:127.0.0.1"];

function fromIp(ip: string): Record<string, unknown> {
  return { extraHeaders: { "x-forwarded-for": ip } };
}

const askResponse = JSON.stringify({
  action: "ask",
  message: "Why a nested loop?",
  lineRef: null,
});

const scorecardResponse = JSON.stringify({
  complexity: { score: 3, evidence: [] },
  codeQuality: { score: 3, evidence: [] },
  edgeCases: { score: 3, evidence: [] },
  communication: { score: 3, evidence: [] },
  summary: "Solid.",
  strengths: [],
  improvements: [],
});

function collectEvents<T>(client: ClientSocket, event: string): T[] {
  const received: T[] = [];
  client.on(event, (payload: T) => {
    received.push(payload);
  });
  return received;
}

/** Joins and waits for the join's own ROOM_SYNC too, so a later sync wait sees only new ones. */
async function joinAs(client: ClientSocket, displayName: string): Promise<RoomState> {
  const joinedP = waitForEvent(client, SocketEvents.USER_JOINED);
  const hydratedP = waitForEvent<RoomState>(client, SocketEvents.ROOM_SYNC);
  client.emit(SocketEvents.USER_JOIN, { displayName });
  const [, hydrated] = await Promise.all([joinedP, hydratedP]);
  return hydrated;
}

async function waitForCount<T>(received: T[], count: number, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (received.length < count) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${count} events; got ${received.length}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("interviewer handler", () => {
  let cleanup: (() => Promise<void>) | undefined;
  let interviewers: InterviewerSupervisor | undefined;
  const clients: ClientSocket[] = [];
  const logger = createLogger("silent");

  beforeEach(() => {
    metricsRegistry.reset();
  });

  afterEach(async () => {
    await interviewers?.close();
    interviewers = undefined;
    for (const c of clients) c.disconnect();
    clients.length = 0;
    if (cleanup) {
      await cleanup();
      cleanup = undefined;
    }
  });

  async function setup(options?: {
    deps?: Partial<SocketIODeps>;
    mode?: "collaboration" | "interview";
    displayName?: string;
    clientOptions?: Record<string, unknown>;
  }) {
    const store = wrapStoreForPurity(new MemoryRoomStore());
    const room = await createRoomHandle(store, options?.mode ?? "collaboration");
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
    });

    const server = await createTestServer();
    cleanup = server.cleanup;

    ({ interviewers } = setupSocketIO(server.io, logger, {
      roomStore: store,
      openaiComplete: vi.fn().mockResolvedValue(askResponse),
      enableInterviewer: true,
      interviewerEvaluationIntervalMs: 60_000,
      ...options?.deps,
    }));

    const client = createTestClient(server.port, room.roomCode, options?.clientOptions);
    clients.push(client);
    await waitForEvent(client, "connect");

    await joinAs(client, options?.displayName ?? "Alice");

    return { room, client, server };
  }

  async function joinPeer(
    port: number,
    roomCode: string,
    displayName: string,
    clientOptions?: Record<string, unknown>,
  ) {
    const peer = createTestClient(port, roomCode, clientOptions);
    clients.push(peer);
    await waitForEvent(peer, "connect");
    await joinAs(peer, displayName);
    return peer;
  }

  async function enableAndWaitForIntro(client: ClientSocket): Promise<void> {
    const introP = waitForEvent(client, SocketEvents.INTERVIEWER_MESSAGE);
    client.emit(SocketEvents.INTERVIEWER_TOGGLE, { enabled: true });
    await introP;
  }

  it("enables the interviewer, syncs room state, and sends the intro", async () => {
    const { room, client } = await setup();

    const syncP = waitForEvent<RoomState>(client, SocketEvents.ROOM_SYNC);
    const stateP = waitForEvent<InterviewerStatePayload>(client, SocketEvents.INTERVIEWER_STATE);
    const introP = waitForEvent<InterviewerMessage>(client, SocketEvents.INTERVIEWER_MESSAGE);
    client.emit(SocketEvents.INTERVIEWER_TOGGLE, { enabled: true });

    const sync = await syncP;
    const state = await stateP;
    const intro = await introP;

    expect(sync.interviewerEnabled).toBe(true);
    expect((await room.read()).interviewerEnabled).toBe(true);
    expect(state.enabled).toBe(true);
    expect(intro.role).toBe("interviewer");
    expect(intro.trigger).toBe("session_start");
    expect(intro.text).toContain("Two Sum");
  });

  it("relays candidate messages and replies with the LLM answer", async () => {
    const { client } = await setup();

    const messages = collectEvents<InterviewerMessage>(client, SocketEvents.INTERVIEWER_MESSAGE);
    client.emit(SocketEvents.INTERVIEWER_TOGGLE, { enabled: true });
    await waitForCount(messages, 1); // intro

    client.emit(SocketEvents.INTERVIEWER_USER_MESSAGE, { text: "I'll sort first." });
    await waitForCount(messages, 3); // echo + reply

    expect(messages[1]).toMatchObject({ role: "user", text: "I'll sort first." });
    expect(messages[2]).toMatchObject({ role: "interviewer", text: "Why a nested loop?" });
  });

  it("rejects the toggle when the interviewer feature is disabled", async () => {
    const { client } = await setup({ deps: { enableInterviewer: false } });

    const errorP = waitForEvent<{ message: string }>(client, SocketEvents.INTERVIEWER_ERROR);
    client.emit(SocketEvents.INTERVIEWER_TOGGLE, { enabled: true });
    const error = await errorP;

    expect(error.message).toContain("disabled");
  });

  it("rejects the toggle when OpenAI is not configured", async () => {
    const { client } = await setup({ deps: { openaiComplete: undefined } });

    const errorP = waitForEvent<{ message: string }>(client, SocketEvents.INTERVIEWER_ERROR);
    client.emit(SocketEvents.INTERVIEWER_TOGGLE, { enabled: true });
    const error = await errorP;

    expect(error.message).toContain("not available");
  });

  it("blocks candidates from toggling in interview mode via auth middleware", async () => {
    const { room, server } = await setup({ mode: "interview", displayName: "Ivy" });
    expect((await room.read()).users[0]?.role).toBe("interviewer");

    const candidate = createTestClient(server.port, room.roomCode);
    clients.push(candidate);
    await waitForEvent(candidate, "connect");
    const joinP = waitForEvent(candidate, SocketEvents.USER_JOINED);
    candidate.emit(SocketEvents.USER_JOIN, { displayName: "Cam" });
    await joinP;

    const rejectedP = waitForEvent<{ event: string; reason: string }>(
      candidate,
      SocketEvents.EVENT_REJECTED,
    );
    candidate.emit(SocketEvents.INTERVIEWER_TOGGLE, { enabled: true });
    const rejected = await rejectedP;

    expect(rejected.event).toBe(SocketEvents.INTERVIEWER_TOGGLE);
    expect((await room.read()).interviewerEnabled).toBe(false);
  });

  it("keeps the intervention budget when the interviewer is toggled off and on", async () => {
    const openaiComplete = vi.fn().mockResolvedValue(askResponse);
    const { room, client } = await setup({
      deps: { openaiComplete, interviewerTriggerConfig: { maxInterventions: 1 } },
    });

    const messages = collectEvents<InterviewerMessage>(client, SocketEvents.INTERVIEWER_MESSAGE);
    const states = collectEvents<InterviewerStatePayload>(client, SocketEvents.INTERVIEWER_STATE);
    client.emit(SocketEvents.INTERVIEWER_TOGGLE, { enabled: true });
    await waitForCount(messages, 1); // intro
    client.emit(SocketEvents.INTERVIEWER_USER_MESSAGE, { text: "I'll sort first." });
    await waitForCount(messages, 3); // echo + reply

    client.emit(SocketEvents.INTERVIEWER_TOGGLE, { enabled: false });
    client.emit(SocketEvents.INTERVIEWER_TOGGLE, { enabled: true });
    await waitForCount(messages, 4); // second intro
    client.emit(SocketEvents.INTERVIEWER_USER_MESSAGE, { text: "Still sorting." });
    await waitForCount(messages, 5); // echo only
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(openaiComplete).toHaveBeenCalledTimes(1);
    expect(messages).toHaveLength(5);
    expect((await room.read()).interviewerInterventionsUsed).toBe(1);
    expect(states.filter((state) => state.enabled).at(-1)?.interventionsUsed).toBe(1);
  });

  it("sends the disabled state with the version of the disable's commit", async () => {
    const { client, room } = await setup();
    await enableAndWaitForIntro(client);
    const disabled = waitForEvent<InterviewerStatePayload>(client, SocketEvents.INTERVIEWER_STATE, {
      accept: (state) => !state.enabled,
    });
    // Sent with the room sync of the same commit.
    const disabledSync = waitForEvent<RoomState>(client, SocketEvents.ROOM_SYNC, {
      accept: (sync) => !sync.interviewerEnabled,
    });

    client.emit(SocketEvents.INTERVIEWER_TOGGLE, { enabled: false });

    expect((await disabled).stateVersion).toBe((await disabledSync).stateVersion);
    expect((await disabled).stateVersion).toBeGreaterThan(0);
    expect((await room.read()).interviewerEnabled).toBe(false);
  });

  it("rejects End interview from the candidate in interview mode", async () => {
    const { client, room, server } = await setup({ mode: "interview", displayName: "Ivy" });
    await enableAndWaitForIntro(client);
    const candidate = await joinPeer(server.port, room.roomCode, "Cam");

    const pending = collectEvents(client, SocketEvents.SCORECARD_PENDING);
    const rejectedP = waitForEvent<{ event: string; reason: string }>(
      candidate,
      SocketEvents.EVENT_REJECTED,
    );
    candidate.emit(SocketEvents.INTERVIEWER_END);
    const rejected = await rejectedP;
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(rejected.event).toBe(SocketEvents.INTERVIEWER_END);
    expect(pending).toHaveLength(0);
  });

  it("lets the interviewer end the interview in interview mode", async () => {
    const { client, room, server } = await setup({ mode: "interview", displayName: "Ivy" });
    await enableAndWaitForIntro(client);
    await joinPeer(server.port, room.roomCode, "Cam");

    const pendingP = waitForEvent(client, SocketEvents.SCORECARD_PENDING);
    client.emit(SocketEvents.INTERVIEWER_END);

    await expect(pendingP).resolves.toEqual({ requestedBy: "session_end" });
  });

  it("lets either peer end the interview in collaboration mode", async () => {
    const { client, room, server } = await setup();
    await enableAndWaitForIntro(client);
    const peer = await joinPeer(server.port, room.roomCode, "Bob");

    const pendingP = waitForEvent(peer, SocketEvents.SCORECARD_PENDING);
    peer.emit(SocketEvents.INTERVIEWER_END);

    await expect(pendingP).resolves.toEqual({ requestedBy: "session_end" });
  });

  it("re-checks the role inside the handler when End interview skips the middleware", async () => {
    const store = wrapStoreForPurity(new MemoryRoomStore());
    const room = await createRoomHandle(store, "interview");
    await room.edit((draft) => {
      draft.problemId = VALID_UUID;
      draft.interviewerEnabled = true;
      draft.addUser("Ivy", "interviewer", "interviewer-socket");
    });
    const server = await createTestServer();
    cleanup = server.cleanup;
    server.io.on("connection", (socket) => {
      socket.data.roomCode = room.roomCode;
      registerInterviewerHandler(server.io, socket, logger, {
        roomStore: store,
        interviewers: { send: vi.fn().mockResolvedValue(true) },
        enableInterviewer: true,
        ipRateLimiter: new IpRateLimiter(),
        messagesPerHourPerIp: 30,
        togglesPerHourPerIp: 10,
      });
    });

    const candidate = createTestClient(server.port, room.roomCode);
    clients.push(candidate);
    await waitForEvent(candidate, "connect");
    // Socket.io gives the client the same id the server socket has.
    await room.edit((draft) => {
      draft.addUser("Cam", "candidate", candidate.id as string);
    });
    const errorP = waitForEvent<{ message: string }>(candidate, SocketEvents.INTERVIEWER_ERROR);
    candidate.emit(SocketEvents.INTERVIEWER_END);

    expect((await errorP).message).toContain("Only the interviewer");
  });

  it("rejects messages past the per-IP limit and leaves another IP unaffected", async () => {
    const { client, room, server } = await setup({
      deps: { trustedProxyIps: TRUSTED_PROXY_IPS, rateLimits: { interviewerMessagesPerHour: 1 } },
      clientOptions: fromIp("203.0.113.10"),
    });
    const messages = collectEvents<InterviewerMessage>(client, SocketEvents.INTERVIEWER_MESSAGE);
    client.emit(SocketEvents.INTERVIEWER_TOGGLE, { enabled: true });
    await waitForCount(messages, 1); // intro
    client.emit(SocketEvents.INTERVIEWER_USER_MESSAGE, { text: "First." });
    await waitForCount(messages, 3); // echo + reply

    const errorP = waitForEvent<{ message: string }>(client, SocketEvents.INTERVIEWER_ERROR);
    client.emit(SocketEvents.INTERVIEWER_USER_MESSAGE, { text: "Second." });
    expect((await errorP).message).toMatch(
      /^Too many interviewer messages\. Try again in \d+ minutes?\.$/,
    );

    const peer = await joinPeer(server.port, room.roomCode, "Bob", fromIp("203.0.113.11"));
    const peerEchoP = waitForEvent<InterviewerMessage>(peer, SocketEvents.INTERVIEWER_MESSAGE, {
      accept: (message) => message.role === "user",
    });
    peer.emit(SocketEvents.INTERVIEWER_USER_MESSAGE, { text: "From another IP." });

    expect((await peerEchoP).text).toBe("From another IP.");
    expect(messages.some((message) => message.text === "Second.")).toBe(false);
  });

  it("rejects toggles past the per-IP limit", async () => {
    const { client, room } = await setup({
      deps: { rateLimits: { interviewerTogglesPerHour: 1 } },
    });
    await enableAndWaitForIntro(client);

    const errorP = waitForEvent<{ message: string }>(client, SocketEvents.INTERVIEWER_ERROR);
    client.emit(SocketEvents.INTERVIEWER_TOGGLE, { enabled: false });

    expect((await errorP).message).toContain("Too many interviewer toggles");
    expect((await room.read()).interviewerEnabled).toBe(true);
  });

  it("limits End interview per IP in a bucket separate from toggles", async () => {
    const { client } = await setup({ deps: { rateLimits: { interviewerTogglesPerHour: 1 } } });
    await enableAndWaitForIntro(client);

    const errors = collectEvents<{ message: string }>(client, SocketEvents.INTERVIEWER_ERROR);
    const pendingP = waitForEvent(client, SocketEvents.SCORECARD_PENDING);
    client.emit(SocketEvents.INTERVIEWER_END);
    await pendingP;
    await waitForCount(errors, 1); // the ask response is not a valid scorecard

    client.emit(SocketEvents.INTERVIEWER_END);
    await waitForCount(errors, 2);

    expect(errors[1]?.message).toContain("Too many End interview requests");
  });

  it("reports an error when the rate limit store fails", async () => {
    const ipRateLimiter = {
      consume: vi.fn((bucket: string) => {
        if (bucket.startsWith("interviewer-")) {
          throw new Error("store down");
        }
        return { allowed: true, retryAfterSeconds: 0 };
      }),
    } satisfies RateLimitConsumer;
    const { client, room } = await setup({ deps: { ipRateLimiter } });

    const errorP = waitForEvent<{ message: string }>(client, SocketEvents.INTERVIEWER_ERROR);
    client.emit(SocketEvents.INTERVIEWER_TOGGLE, { enabled: true });

    expect((await errorP).message).toContain("unavailable");
    expect((await room.read()).interviewerEnabled).toBe(false);
  });

  it("sends 1 scorecard when both collaboration peers end at the same time", async () => {
    const { complete, resolveAll } = createDeferredCompletion();
    const { client, room, server } = await setup({ deps: { openaiComplete: complete } });
    await enableAndWaitForIntro(client);
    const peer = await joinPeer(server.port, room.roomCode, "Bob");

    const pending = collectEvents(client, SocketEvents.SCORECARD_PENDING);
    const readyP = waitForEvent(client, SocketEvents.SCORECARD_READY);
    client.emit(SocketEvents.INTERVIEWER_END);
    peer.emit(SocketEvents.INTERVIEWER_END);
    await vi.waitFor(() => {
      expect(complete).toHaveBeenCalledTimes(1);
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    resolveAll(scorecardResponse);
    await readyP;

    expect(pending).toHaveLength(1);
    expect(complete).toHaveBeenCalledTimes(1);
    expect((await room.read()).interviewerScorecardsUsed).toBe(1);
  });

  it("tells a late client the session ended and answers its message and End", async () => {
    const { client, room, server } = await setup({
      deps: { openaiComplete: vi.fn().mockResolvedValue(scorecardResponse) },
    });
    await enableAndWaitForIntro(client);
    client.emit(SocketEvents.INTERVIEWER_END);
    await vi.waitFor(async () => expect((await room.read()).interviewerSessionId).toBeNull());

    const late = createTestClient(server.port, room.roomCode);
    clients.push(late);
    await waitForEvent(late, "connect");
    const hydrated = await joinAs(late, "Bob");
    const errors = collectEvents<{ message: string }>(late, SocketEvents.INTERVIEWER_ERROR);
    late.emit(SocketEvents.INTERVIEWER_USER_MESSAGE, { text: "Still there?" });
    late.emit(SocketEvents.INTERVIEWER_END);

    expect(hydrated.isInterviewerSessionEnded).toBe(true);
    await waitForCount(errors, 2);
    expect(errors.map((error) => error.message)).toEqual([INTERVIEWER_ENDED, INTERVIEWER_ENDED]);
  });

  async function joinLate(port: number, roomCode: string) {
    const late = createTestClient(port, roomCode);
    clients.push(late);
    await waitForEvent(late, "connect");
    const syncs = collectEvents<RoomState>(late, SocketEvents.ROOM_SYNC);
    const hydrated = await joinAs(late, "Bob");
    return { late, hydrated, syncs };
  }

  it("tells a client that joins during the scorecard it's pending, then sends the outcome", async () => {
    const { complete, resolveAll } = createDeferredCompletion();
    const { client, room, server } = await setup({ deps: { openaiComplete: complete } });
    await enableAndWaitForIntro(client);
    client.emit(SocketEvents.INTERVIEWER_END);
    await vi.waitFor(() => expect(complete).toHaveBeenCalledTimes(1));

    const { late, hydrated, syncs } = await joinLate(server.port, room.roomCode);
    const pending = collectEvents(late, SocketEvents.SCORECARD_PENDING);
    late.emit(SocketEvents.INTERVIEWER_USER_MESSAGE, { text: "Done yet?" });
    late.emit(SocketEvents.INTERVIEWER_END);
    await waitForCount(pending, 2);
    const readyP = waitForEvent(late, SocketEvents.SCORECARD_READY);
    resolveAll(scorecardResponse);
    await readyP;

    expect(hydrated.isScorecardPending).toBe(true);
    expect(pending).toEqual([{ requestedBy: "session_end" }, { requestedBy: "session_end" }]);
    await vi.waitFor(() =>
      expect(syncs.at(-1)).toMatchObject({
        isInterviewerSessionEnded: true,
        isScorecardPending: false,
      }),
    );
  });

  it("shows no pending scorecard to a client that joins after it failed", async () => {
    const complete = vi.fn().mockRejectedValue(new Error("model down"));
    const { client, room, server } = await setup({ deps: { openaiComplete: complete } });
    await enableAndWaitForIntro(client);
    const errorP = waitForEvent(client, SocketEvents.INTERVIEWER_ERROR);
    client.emit(SocketEvents.INTERVIEWER_END);
    await errorP;

    const { hydrated } = await joinLate(server.port, room.roomCode);

    expect(hydrated.isScorecardPending).toBe(false);
  });

  it("keeps the room counters when 2 sockets toggle at the same time", async () => {
    const openaiComplete = vi.fn().mockResolvedValue(askResponse);
    const { client, room, server } = await setup({
      deps: { openaiComplete, interviewerTriggerConfig: { maxInterventions: 1 } },
    });
    const messages = collectEvents<InterviewerMessage>(client, SocketEvents.INTERVIEWER_MESSAGE);
    await enableAndWaitForIntro(client);
    client.emit(SocketEvents.INTERVIEWER_USER_MESSAGE, { text: "I'll sort first." });
    await waitForCount(messages, 3); // intro + echo + reply
    const lastInterventionAt = (await room.read()).interviewerLastInterventionAt;
    const peer = await joinPeer(server.port, room.roomCode, "Bob");

    const states = collectEvents<InterviewerStatePayload>(client, SocketEvents.INTERVIEWER_STATE);
    client.emit(SocketEvents.INTERVIEWER_TOGGLE, { enabled: false });
    peer.emit(SocketEvents.INTERVIEWER_TOGGLE, { enabled: true });
    await waitForCount(states, 2);
    client.emit(SocketEvents.INTERVIEWER_TOGGLE, { enabled: true });
    await waitForCount(messages, 4); // intro from the agent created after the disable

    client.emit(SocketEvents.INTERVIEWER_USER_MESSAGE, { text: "Still sorting." });
    await waitForCount(messages, 5); // echo only
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(openaiComplete).toHaveBeenCalledTimes(1);
    expect(messages).toHaveLength(5);
    expect((await room.read()).interviewerInterventionsUsed).toBe(1);
    expect((await room.read()).interviewerLastInterventionAt).toBe(lastInterventionAt);
    expect((await room.read()).interviewerScorecardsUsed).toBe(0);
  });

  it("rejects an invalid toggle payload without using the toggle limit", async () => {
    const { client, room } = await setup({
      deps: { rateLimits: { interviewerTogglesPerHour: 1 } },
    });

    const errorP = waitForEvent<{ message: string }>(client, SocketEvents.INTERVIEWER_ERROR);
    client.emit(SocketEvents.INTERVIEWER_TOGGLE, { enabled: "yes" });
    expect((await errorP).message).toBe("Invalid interviewer toggle.");
    expect((await room.read()).interviewerEnabled).toBe(false);

    await enableAndWaitForIntro(client);
    expect((await room.read()).interviewerEnabled).toBe(true);
  });

  it("rejects a blank message without using the message limit", async () => {
    const { client } = await setup({ deps: { rateLimits: { interviewerMessagesPerHour: 1 } } });
    const messages = collectEvents<InterviewerMessage>(client, SocketEvents.INTERVIEWER_MESSAGE);
    await enableAndWaitForIntro(client);

    const errorP = waitForEvent<{ message: string }>(client, SocketEvents.INTERVIEWER_ERROR);
    client.emit(SocketEvents.INTERVIEWER_USER_MESSAGE, { text: "   " });
    expect((await errorP).message).toBe("Invalid message.");

    client.emit(SocketEvents.INTERVIEWER_USER_MESSAGE, { text: "I'll sort first." });
    await waitForCount(messages, 3); // intro + echo + reply
    expect(messages[1]).toMatchObject({ role: "user", text: "I'll sort first." });
    expect(messages[2]).toMatchObject({ role: "interviewer", text: "Why a nested loop?" });
  });

  it("disables the interviewer and clears state", async () => {
    const { room, client } = await setup();

    const states = collectEvents<InterviewerStatePayload>(client, SocketEvents.INTERVIEWER_STATE);
    const introP = waitForEvent(client, SocketEvents.INTERVIEWER_MESSAGE);
    client.emit(SocketEvents.INTERVIEWER_TOGGLE, { enabled: true });
    await introP;

    client.emit(SocketEvents.INTERVIEWER_TOGGLE, { enabled: false });
    const deadline = Date.now() + 3000;
    while (!states.some((state) => state.enabled === false)) {
      if (Date.now() > deadline) {
        throw new Error("Timed out waiting for disabled interviewer state");
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    expect((await room.read()).interviewerEnabled).toBe(false);
  });
});
