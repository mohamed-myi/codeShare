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
import { INTERVIEW_OVER, INTERVIEWER_ENDED } from "../../services/interviewer/interviewerRoom.js";

// Edge cases of AC-M17a, AC-M17b and AC-M16c at the handler boundary.

const ROOM_CODE = "abc-def";
const PROBLEM_ID = "00000000-0000-4000-8000-000000000001";
const OTHER_PROBLEM_ID = "00000000-0000-4000-8000-000000000002";

interface Emitted {
  event: string;
  payload: unknown;
}

function setup(mode: RoomMode, prepare: (room: Room) => void) {
  const room = new Room(ROOM_CODE, mode);
  room.addUser("Ivy", mode === "interview" ? "interviewer" : "peer", "socket-ivy");
  prepare(room);
  const store = {
    get: async () => room,
    update: async <T>(_code: string, mutate: (room: Room) => T) => mutate(room),
  } as unknown as RoomStore;
  const emitted: Emitted[] = [];
  const roomEmitted: Emitted[] = [];
  const handlers = new Map<string, (payload?: unknown) => Promise<void>>();
  const toRoom = () => ({
    emit: (event: string, payload: unknown) => {
      roomEmitted.push({ event, payload });
      return true;
    },
  });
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
    to: toRoom,
  } as unknown as Socket;
  const io = { to: toRoom } as unknown as Server;
  const consume = vi.fn(() => ({ allowed: true, retryAfterSeconds: 0 }));
  const send = vi.fn().mockResolvedValue(true);
  const deps: InterviewerHandlerDeps = {
    roomStore: store,
    interviewers: { send },
    enableInterviewer: true,
    ipRateLimiter: { consume } as unknown as RateLimitConsumer,
    messagesPerHourPerIp: 10,
    togglesPerHourPerIp: 10,
  };
  registerInterviewerHandler(io, socket, createLogger("silent"), deps);
  const fire = async (event: string, payload?: unknown) => {
    const handler = handlers.get(event);
    if (!handler) throw new Error(`no handler for ${event}`);
    await handler(payload);
  };
  const errors = () =>
    emitted
      .filter((e) => e.event === SocketEvents.INTERVIEWER_ERROR)
      .map((e) => (e.payload as { message: string }).message);
  return { room, fire, errors, roomEmitted, consume, send };
}

/** The timer ran on the first problem, and the AI session closed on it. */
function closedSessionOnFirstProblem(room: Room): void {
  room.problemId = PROBLEM_ID;
  room.interviewStartedAt = new Date(Date.now() - 60_000);
  room.interviewerEnabled = true;
  room.interviewerSessionId = null;
  room.interviewerEndedProblemId = PROBLEM_ID;
}

describe("the AI interviewer's answers around the end of an interview", () => {
  it("keeps the Collaboration text for a session that ended while the timer runs", async () => {
    const { fire, errors, send } = setup("interview", closedSessionOnFirstProblem);

    await fire(SocketEvents.INTERVIEWER_USER_MESSAGE, { text: "Hi" });

    expect(errors()).toEqual([INTERVIEWER_ENDED]);
    expect(send).not.toHaveBeenCalled();
  });

  it("answers a chat message after the end and a pick with the interview-over text", async () => {
    const { fire, errors, send } = setup("interview", (room) => {
      closedSessionOnFirstProblem(room);
      room.interviewEndedAt = new Date();
      room.problemId = OTHER_PROBLEM_ID;
    });

    await fire(SocketEvents.INTERVIEWER_USER_MESSAGE, { text: "Next one?" });

    expect(errors()).toEqual([INTERVIEW_OVER]);
    expect(send).not.toHaveBeenCalled();
  });

  it("refuses turning the AI on after the end without counting a toggle", async () => {
    const { room, fire, errors, consume, send } = setup("interview", (r) => {
      r.problemId = PROBLEM_ID;
      r.interviewStartedAt = new Date(Date.now() - 60_000);
      r.interviewEndedAt = new Date();
    });

    await fire(SocketEvents.INTERVIEWER_TOGGLE, { enabled: true });

    expect(errors()).toEqual([INTERVIEW_OVER]);
    expect(consume).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(room.interviewerEnabled).toBe(false);
  });

  it("still turns the AI on in a Collaboration room after a closed session", async () => {
    const { room, fire, errors } = setup("collaboration", (r) => {
      r.problemId = PROBLEM_ID;
    });

    await fire(SocketEvents.INTERVIEWER_TOGGLE, { enabled: true });

    expect(errors()).toEqual([]);
    expect(room.interviewerEnabled).toBe(true);
  });

  it("sends interview:ended with the end commit's version", async () => {
    const { room, fire, roomEmitted } = setup("interview", (r) => {
      r.problemId = PROBLEM_ID;
      r.interviewStartedAt = new Date(Date.now() - 60_000);
    });

    await fire(SocketEvents.INTERVIEWER_END);

    const ended = roomEmitted.filter((e) => e.event === SocketEvents.INTERVIEW_ENDED);
    expect(ended).toEqual([
      {
        event: SocketEvents.INTERVIEW_ENDED,
        payload: { endedBy: "Ivy", stateVersion: room.version },
      },
    ]);
  });
});

describe("End from the header after the AI scored a solved problem (AC-XF1a)", () => {
  it("stops the timer and creates no scorecard", async () => {
    const { room, fire, errors, roomEmitted, send } = setup(
      "interview",
      closedSessionOnFirstProblem,
    );

    await fire(SocketEvents.INTERVIEWER_END);

    expect(errors()).toEqual([]);
    expect(room.interviewEndedAt).toBeInstanceOf(Date);
    // The closed session gets no End, so nothing compiles a scorecard.
    expect(send).not.toHaveBeenCalled();
    expect(room.interviewerPendingScorecard).toBeNull();
    const events = roomEmitted.map((e) => e.event);
    expect(events).not.toContain(SocketEvents.SCORECARD_PENDING);
    expect(events).toContain(SocketEvents.INTERVIEW_ENDED);
  });
});
