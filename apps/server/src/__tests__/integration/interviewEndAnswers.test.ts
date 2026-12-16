import type { RoomMode } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import type { Server, Socket } from "socket.io";
import { describe, expect, it, vi } from "vitest";
import {
  type InterviewerHandlerDeps,
  registerInterviewerHandler,
} from "../../handlers/interviewerHandler.js";
import type { RateLimitConsumer } from "../../lib/ipRateLimiter.js";
import { createLogger } from "../../lib/logger.js";
import { Room } from "../../models/Room.js";
import type { RoomStore } from "../../models/RoomStore.js";

// AC-XF5 (End before the first pick) and AC-NF1 (timer text for End failures).

const ROOM_CODE = "abc-def";
const PROBLEM_ID = "00000000-0000-4000-8000-000000000001";
const TIMER_UNAVAILABLE = "The timer isn't available right now. Try again.";
const NOT_STARTED_INTERVIEW = "The interview starts when the first problem is picked.";
const NOT_STARTED_COLLABORATION = "The AI interviewer starts when a problem is picked.";

interface Emitted {
  event: string;
  payload: unknown;
}

interface SetupOptions {
  mode: RoomMode;
  prepare: (room: Room) => void;
  limiter?: RateLimitConsumer;
  /** The store's update throws, as when the room write fails. */
  isUpdateFailing?: boolean;
}

function setup(options: SetupOptions) {
  const room = new Room(ROOM_CODE, options.mode);
  room.addUser("Ivy", options.mode === "interview" ? "interviewer" : "peer", "socket-ivy");
  options.prepare(room);
  const store = {
    get: async () => room,
    update: async <T>(_code: string, mutate: (room: Room) => T) => {
      if (options.isUpdateFailing) throw new Error("store write failed");
      return mutate(room);
    },
  } as unknown as RoomStore;
  const emitted: Emitted[] = [];
  const roomEmitted: Emitted[] = [];
  const handlers = new Map<string, (payload?: unknown) => Promise<void>>();
  const socket = {
    id: "socket-ivy",
    data: { roomCode: ROOM_CODE, clientIp: "203.0.113.1" },
    handshake: { headers: {} },
    on: (event: string, handler: (payload?: unknown) => Promise<void>) => {
      handlers.set(event, handler);
    },
    emit: (event: string, payload: unknown) => {
      emitted.push({ event, payload });
      return true;
    },
    to: () => ({
      emit: (event: string, payload: unknown) => {
        roomEmitted.push({ event, payload });
        return true;
      },
    }),
  } as unknown as Socket;
  const io = {
    to: () => ({
      emit: (event: string, payload: unknown) => {
        roomEmitted.push({ event, payload });
        return true;
      },
    }),
  } as unknown as Server;
  const consume = vi.fn(
    options.limiter?.consume ?? (() => ({ allowed: true, retryAfterSeconds: 0 })),
  );
  const send = vi.fn().mockResolvedValue(true);
  const deps: InterviewerHandlerDeps = {
    roomStore: store,
    interviewers: { send },
    enableInterviewer: true,
    ipRateLimiter: { consume } as RateLimitConsumer,
    messagesPerHourPerIp: 10,
    togglesPerHourPerIp: 10,
  };
  registerInterviewerHandler(io, socket, createLogger("silent"), deps);
  const fire = async (event: string, payload?: unknown) => {
    const handler = handlers.get(event);
    if (!handler) throw new Error(`no handler for ${event}`);
    await handler(payload);
  };
  return { room, fire, emitted, roomEmitted, consume, send };
}

function errorsOf(emitted: Emitted[]): string[] {
  return emitted
    .filter((e) => e.event === SocketEvents.INTERVIEWER_ERROR)
    .map((e) => (e.payload as { message: string }).message);
}

function endBucketCalls(consume: ReturnType<typeof vi.fn>): unknown[][] {
  return consume.mock.calls.filter((call) => call[0] === "interviewer-end");
}

/** The AI interviewer is on with an open session. */
function aiOn(room: Room): void {
  room.interviewerEnabled = true;
  room.interviewerSessionId = "session-1";
}

describe("End while the AI interviewer is on and no problem is picked (AC-XF5)", () => {
  it("answers in an interview room that the interview starts at the first pick", async () => {
    const { fire, emitted, consume, send } = setup({ mode: "interview", prepare: aiOn });

    await fire(SocketEvents.INTERVIEWER_END);

    expect(errorsOf(emitted)).toEqual([NOT_STARTED_INTERVIEW]);
    expect(endBucketCalls(consume)).toHaveLength(0);
    expect(send).not.toHaveBeenCalled();
  });

  it("answers in a Collaboration room that the AI starts when a problem is picked", async () => {
    const { fire, emitted, consume, send } = setup({ mode: "collaboration", prepare: aiOn });

    await fire(SocketEvents.INTERVIEWER_END);

    expect(errorsOf(emitted)).toEqual([NOT_STARTED_COLLABORATION]);
    expect(endBucketCalls(consume)).toHaveLength(0);
    expect(send).not.toHaveBeenCalled();
  });

  it("isn't counted toward the End rate limit, even when it is used up", async () => {
    const { fire, emitted } = setup({
      mode: "interview",
      prepare: aiOn,
      limiter: {
        consume: (bucket: string) =>
          bucket === "interviewer-end"
            ? { allowed: false, retryAfterSeconds: 600 }
            : { allowed: true, retryAfterSeconds: 0 },
      },
    });

    await fire(SocketEvents.INTERVIEWER_END);
    await fire(SocketEvents.INTERVIEWER_END);

    expect(errorsOf(emitted)).toEqual([NOT_STARTED_INTERVIEW, NOT_STARTED_INTERVIEW]);
  });
});

/** The timer runs on a picked problem. */
function started(room: Room): void {
  room.problemId = PROBLEM_ID;
  room.interviewStartedAt = new Date();
}

/** The timer runs, and the AI interviewer is on with its session wrapped on the problem. */
function startedWithWrappedAi(room: Room): void {
  started(room);
  room.interviewerEnabled = true;
  room.interviewerSessionId = null;
  room.interviewerEndedProblemId = PROBLEM_ID;
}

const failingLimiter: RateLimitConsumer = {
  consume: () => {
    throw new Error("rate limit store down");
  },
};

describe("End failures in an interview room with no open AI session (AC-NF1)", () => {
  it.each([
    ["the AI off", started],
    ["the AI session wrapped", startedWithWrappedAi],
  ])("answers a failed rate limit check with the timer text, with %s", async (_label, prepare) => {
    const { room, fire, emitted } = setup({ mode: "interview", prepare, limiter: failingLimiter });

    await fire(SocketEvents.INTERVIEWER_END);

    expect(errorsOf(emitted)).toEqual([TIMER_UNAVAILABLE]);
    expect(room.interviewEndedAt).toBeNull();
  });

  it.each([
    ["the AI off", started],
    ["the AI session wrapped", startedWithWrappedAi],
  ])("answers a failed room write with the timer text, with %s", async (_label, prepare) => {
    const { fire, emitted } = setup({ mode: "interview", prepare, isUpdateFailing: true });

    await fire(SocketEvents.INTERVIEWER_END);

    expect(errorsOf(emitted)).toEqual([TIMER_UNAVAILABLE]);
  });
});
