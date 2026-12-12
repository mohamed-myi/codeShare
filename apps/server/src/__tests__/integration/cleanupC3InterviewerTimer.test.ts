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

const TIMER_UNAVAILABLE = "The timer isn't available right now. Try again.";
const ROOM_CODE = "abc-def";

interface Emitted {
  event: string;
  payload: unknown;
}

/** An interview room with the interviewer seated and the timer started. */
function interviewRoom(): Room {
  const room = new Room(ROOM_CODE, "interview");
  room.addUser("Ivy", "interviewer", "socket-ivy");
  room.interviewStartedAt = new Date();
  return room;
}

function setup(options: {
  limiter?: RateLimitConsumer;
  /** The store's update finds no room, as when the room is gone mid-request. */
  isRoomGoneOnUpdate?: boolean;
}) {
  const room = interviewRoom();
  const store = {
    get: async () => room,
    update: async <T>(_code: string, mutate: (room: Room) => T) =>
      options.isRoomGoneOnUpdate ? undefined : mutate(room),
  } as unknown as RoomStore;
  const emitted: Emitted[] = [];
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
  } as unknown as Socket;
  const io = { to: () => ({ emit: vi.fn() }) } as unknown as Server;
  const deps: InterviewerHandlerDeps = {
    roomStore: store,
    enableInterviewer: true,
    ipRateLimiter: options.limiter ?? { consume: () => ({ allowed: true, retryAfterSeconds: 0 }) },
    messagesPerHourPerIp: 10,
    togglesPerHourPerIp: 10,
  };
  registerInterviewerHandler(io, socket, createLogger("silent"), deps);
  const send = async (event: string, payload?: unknown) => {
    const handler = handlers.get(event);
    if (!handler) throw new Error(`no handler for ${event}`);
    await handler(payload);
  };
  return { send, emitted };
}

const targetRejections = (emitted: Emitted[]) =>
  emitted.filter(
    (e) =>
      e.event === SocketEvents.EVENT_REJECTED &&
      (e.payload as { event?: string }).event === SocketEvents.INTERVIEW_TARGET_SET,
  );
const interviewerErrors = (emitted: Emitted[]) =>
  emitted.filter((e) => e.event === SocketEvents.INTERVIEWER_ERROR);

describe("c3 entry 4: timer failures use timer events and text", () => {
  it("rejects a rate-limited target with EVENT_REJECTED and no INTERVIEWER_ERROR", async () => {
    const { send, emitted } = setup({
      limiter: { consume: () => ({ allowed: false, retryAfterSeconds: 30 }) },
    });

    await send(SocketEvents.INTERVIEW_TARGET_SET, { minutes: 45 });

    const [rejected] = targetRejections(emitted);
    expect(rejected?.payload).toMatchObject({ reason: expect.stringMatching(/timer target/) });
    expect(interviewerErrors(emitted)).toHaveLength(0);
  });

  it("rejects a target with timer text when the rate limit store fails", async () => {
    const { send, emitted } = setup({
      limiter: {
        consume: () => {
          throw new Error("store down");
        },
      },
    });

    await send(SocketEvents.INTERVIEW_TARGET_SET, { minutes: 45 });

    expect(targetRejections(emitted)[0]?.payload).toMatchObject({ reason: TIMER_UNAVAILABLE });
    expect(interviewerErrors(emitted)).toHaveLength(0);
  });

  it("rejects a target whose room is gone with the timer text", async () => {
    const { send, emitted } = setup({ isRoomGoneOnUpdate: true });

    await send(SocketEvents.INTERVIEW_TARGET_SET, { minutes: 45 });

    expect(targetRejections(emitted)[0]?.payload).toMatchObject({ reason: TIMER_UNAVAILABLE });
    expect(interviewerErrors(emitted)).toHaveLength(0);
  });

  it("answers an AI-off End whose room is gone with the timer text on INTERVIEWER_ERROR", async () => {
    const { send, emitted } = setup({ isRoomGoneOnUpdate: true });

    await send(SocketEvents.INTERVIEWER_END);

    expect(interviewerErrors(emitted).map((e) => e.payload)).toEqual([
      expect.objectContaining({ message: TIMER_UNAVAILABLE }),
    ]);
  });
});
