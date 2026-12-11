import { SocketEvents } from "@codeshare/shared";
import type { Socket } from "socket.io";
import { describe, expect, it, vi } from "vitest";
import { requestIdLogField } from "../../lib/logger.js";
import type { Room } from "../../models/Room.js";
import { createAuthMiddleware } from "../authMiddleware.js";

function mockSocket(overrides: Record<string, unknown> = {}): Socket {
  return {
    id: "sock-1",
    data: { roomCode: "abc-xyz" },
    // Not yet in its Socket.io room, so a missing seat stays on the silent path.
    rooms: new Set(["sock-1"]),
    conn: { close: vi.fn() },
    emit: vi.fn(),
    ...overrides,
  } as unknown as Socket;
}

function mockRoom(overrides: Record<string, unknown> = {}) {
  return {
    mode: "collaboration" as const,
    users: [{ id: "u1", socketId: "sock-1", role: "peer", connected: true }],
    pendingHintRequest: null,
    canExecute: () => ({ allowed: true }),
    canSwitchProblem: () => ({ allowed: true }),
    ...overrides,
  };
}

function mockLogger() {
  return {
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
    error: vi.fn(),
  };
}

describe("authMiddleware logging", () => {
  it("logs warn when roomCode is missing", async () => {
    const logger = mockLogger();
    const roomStore = { get: vi.fn() };
    const middleware = createAuthMiddleware(roomStore, { logger: logger as never });
    const socket = mockSocket({ data: {} });
    const next = vi.fn();

    const perEventFn = middleware(socket);
    await perEventFn([SocketEvents.CODE_RUN], next);

    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "socket_event_rejected",
        socket_id: "sock-1",
        event_name: SocketEvents.CODE_RUN,
        reason: "missing_room_code",
      }),
      "Auth middleware: missing roomCode",
    );
    expect(next).toHaveBeenCalledWith(expect.any(Error));
  });

  it("logs warn when room is not found", async () => {
    const logger = mockLogger();
    const roomStore = { get: vi.fn().mockResolvedValue(undefined) };
    const middleware = createAuthMiddleware(roomStore, { logger: logger as never });
    const socket = mockSocket();
    const next = vi.fn();

    const perEventFn = middleware(socket);
    await perEventFn([SocketEvents.CODE_RUN], next);

    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "socket_event_rejected",
        socket_id: "sock-1",
        event_name: SocketEvents.CODE_RUN,
        room_code_hash: expect.any(String),
        reason: "room_not_found",
      }),
      "Auth middleware: room not found",
    );
  });

  it("logs warn when user is not in room", async () => {
    const logger = mockLogger();
    const room = mockRoom({ users: [] });
    const roomStore = { get: vi.fn().mockResolvedValue(room) };
    const middleware = createAuthMiddleware(roomStore, { logger: logger as never });
    const socket = mockSocket();
    const next = vi.fn();

    const perEventFn = middleware(socket);
    await perEventFn([SocketEvents.CODE_RUN], next);

    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "socket_event_rejected",
        socket_id: "sock-1",
        event_name: SocketEvents.CODE_RUN,
        room_code_hash: expect.any(String),
        reason: "user_not_in_room",
      }),
      "Auth middleware: user not in room",
    );
  });

  it("logs info when interviewer-only event is rejected for candidate", async () => {
    const logger = mockLogger();
    const room = mockRoom({
      mode: "interview",
      users: [{ id: "u1", socketId: "sock-1", role: "candidate", connected: true }],
    });
    const roomStore = { get: vi.fn().mockResolvedValue(room) };
    const middleware = createAuthMiddleware(roomStore, { logger: logger as never });
    const socket = mockSocket();
    const next = vi.fn();

    const perEventFn = middleware(socket);
    await perEventFn([SocketEvents.PROBLEM_SELECT], next);

    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "socket_event_rejected",
        socket_id: "sock-1",
        event_name: SocketEvents.PROBLEM_SELECT,
        room_code_hash: expect.any(String),
        user_id: "u1",
        role: "candidate",
        reason: "interviewer_only_event",
      }),
      "Auth middleware: interviewer-only event rejected",
    );
    expect(socket.emit).toHaveBeenCalledWith(
      SocketEvents.EVENT_REJECTED,
      expect.objectContaining({ event: SocketEvents.PROBLEM_SELECT }),
    );
    expect(next).not.toHaveBeenCalled();
  });

  it("lets only the interviewer reset the editor in interview mode", async () => {
    const room = mockRoom({
      mode: "interview",
      users: [
        { id: "u1", socketId: "sock-1", role: "candidate", connected: true },
        { id: "u2", socketId: "sock-2", role: "interviewer", connected: true },
      ],
    });
    const middleware = createAuthMiddleware({ get: vi.fn().mockResolvedValue(room) });
    const candidateNext = vi.fn();
    const interviewerNext = vi.fn();

    await middleware(mockSocket())([SocketEvents.EDITOR_RESET], candidateNext);
    await middleware(mockSocket({ id: "sock-2" }))([SocketEvents.EDITOR_RESET], interviewerNext);

    expect(candidateNext).not.toHaveBeenCalled();
    expect(interviewerNext).toHaveBeenCalledWith();
  });

  it("logs info when hint request is blocked in interview mode", async () => {
    const logger = mockLogger();
    const room = mockRoom({
      mode: "interview",
      users: [{ id: "u1", socketId: "sock-1", role: "interviewer", connected: true }],
    });
    const roomStore = { get: vi.fn().mockResolvedValue(room) };
    const middleware = createAuthMiddleware(roomStore, { logger: logger as never });
    const socket = mockSocket();
    const next = vi.fn();

    const perEventFn = middleware(socket);
    await perEventFn([SocketEvents.HINT_REQUEST], next);

    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "socket_event_rejected",
        socket_id: "sock-1",
        event_name: SocketEvents.HINT_REQUEST,
        room_code_hash: expect.any(String),
        reason: "blocked_in_interview_mode",
      }),
      "Auth middleware: blocked in interview mode",
    );
    expect(next).not.toHaveBeenCalled();
  });

  it("works without logger (backward compatible)", async () => {
    const room = mockRoom();
    const roomStore = { get: vi.fn().mockResolvedValue(room) };
    const middleware = createAuthMiddleware(roomStore);
    const socket = mockSocket();
    const next = vi.fn();

    const perEventFn = middleware(socket);
    await perEventFn([SocketEvents.CODE_RUN], next);

    expect(next).toHaveBeenCalledWith();
  });

  it("does not call next when execution is rejected by room state", async () => {
    const room = mockRoom({
      canExecute: () => ({ allowed: false, reason: "Execution already in progress." }),
    });
    const roomStore = { get: vi.fn().mockResolvedValue(room) };
    const middleware = createAuthMiddleware(roomStore);
    const socket = mockSocket();
    const next = vi.fn();

    const perEventFn = middleware(socket);
    await perEventFn([SocketEvents.CODE_RUN], next);

    expect(socket.emit).toHaveBeenCalledWith(SocketEvents.EVENT_REJECTED, {
      event: SocketEvents.CODE_RUN,
      reason: "Execution already in progress.",
    });
    expect(next).not.toHaveBeenCalled();
  });

  it("does not call next when problem switching is rejected by room state", async () => {
    const room = mockRoom({
      canSwitchProblem: () => ({
        allowed: false,
        reason: "Cannot switch problems while code is running.",
      }),
    });
    const roomStore = { get: vi.fn().mockResolvedValue(room) };
    const middleware = createAuthMiddleware(roomStore);
    const socket = mockSocket();
    const next = vi.fn();

    const perEventFn = middleware(socket);
    await perEventFn([SocketEvents.PROBLEM_IMPORT], next);

    expect(socket.emit).toHaveBeenCalledWith(SocketEvents.EVENT_REJECTED, {
      event: SocketEvents.PROBLEM_IMPORT,
      reason: "Cannot switch problems while code is running.",
    });
    expect(next).not.toHaveBeenCalled();
  });

  it("calls next for an allowed guarded event", async () => {
    const room = mockRoom();
    const roomStore = { get: vi.fn().mockResolvedValue(room) };
    const middleware = createAuthMiddleware(roomStore);
    const socket = mockSocket();
    const next = vi.fn();

    const perEventFn = middleware(socket);
    await perEventFn([SocketEvents.CODE_RUN], next);

    expect(socket.emit).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith();
  });
});

describe("authMiddleware requestId", () => {
  it("assigns UUID requestId to socket.data on every event", async () => {
    const room = mockRoom();
    const roomStore = { get: vi.fn().mockResolvedValue(room) };
    const middleware = createAuthMiddleware(roomStore);
    const socket = mockSocket();
    const next = vi.fn();

    const perEventFn = middleware(socket);
    await perEventFn([SocketEvents.CODE_RUN], next);

    expect(socket.data.requestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
  });

  it("assigns requestId for bypass events (USER_JOIN)", async () => {
    const roomStore = { get: vi.fn() };
    const middleware = createAuthMiddleware(roomStore);
    const socket = mockSocket();
    const next = vi.fn();

    const perEventFn = middleware(socket);
    await perEventFn([SocketEvents.USER_JOIN], next);

    expect(socket.data.requestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(next).toHaveBeenCalledWith();
  });

  it("each event gets a unique requestId", async () => {
    const room = mockRoom();
    const roomStore = { get: vi.fn().mockResolvedValue(room) };
    const middleware = createAuthMiddleware(roomStore);
    const socket = mockSocket();
    const next = vi.fn();

    const perEventFn = middleware(socket);
    await perEventFn([SocketEvents.CODE_RUN], next);
    const firstId = socket.data.requestId;

    await perEventFn([SocketEvents.CODE_RUN], next);
    const secondId = socket.data.requestId;

    expect(firstId).not.toBe(secondId);
  });

  it("keeps each event's own requestId when a later event's room read finishes first", async () => {
    const reads: Array<(room: Room) => void> = [];
    const roomStore = {
      get: vi.fn(() => new Promise<Room | undefined>((resolve) => reads.push(resolve))),
    };
    const socket = mockSocket();
    const perEvent = createAuthMiddleware(roomStore)(socket);
    const seen: Record<string, unknown> = {};
    const nextFor = (name: string) => () => {
      seen[name] = socket.data.requestId;
    };

    const first = perEvent([SocketEvents.CODE_RUN], nextFor("first"));
    const second = perEvent([SocketEvents.CODE_SUBMIT], nextFor("second"));
    reads[1](mockRoom() as unknown as Room);
    await second;
    reads[0](mockRoom() as unknown as Room);
    await first;

    expect(seen.first).toEqual(expect.any(String));
    expect(seen.second).toEqual(expect.any(String));
    expect(seen.first).not.toBe(seen.second);
  });

  it("keeps an event's requestId in its log context after an await while a later event runs", async () => {
    const roomStore = { get: vi.fn().mockResolvedValue(mockRoom()) };
    const socket = mockSocket();
    const perEvent = createAuthMiddleware(roomStore)(socket);
    const logged: Record<string, string | undefined> = {};
    let resumeFirst = () => {};
    const firstPaused = new Promise<void>((resolve) => {
      resumeFirst = resolve;
    });

    await perEvent([SocketEvents.CODE_RUN], () => {
      void (async () => {
        logged.firstBefore = requestIdLogField(socket).request_id;
        await firstPaused;
        logged.firstAfter = requestIdLogField(socket).request_id;
      })();
    });
    await perEvent([SocketEvents.CODE_SUBMIT], () => {
      logged.second = requestIdLogField(socket).request_id;
    });
    resumeFirst();
    await vi.waitFor(() => expect(logged.firstAfter).toBeDefined());

    expect(logged.firstAfter).toBe(logged.firstBefore);
    expect(logged.second).toEqual(expect.any(String));
    expect(logged.firstAfter).not.toBe(logged.second);
  });

  it("requestId appears in rejection log entries", async () => {
    const logger = mockLogger();
    const roomStore = { get: vi.fn().mockResolvedValue(undefined) };
    const middleware = createAuthMiddleware(roomStore, { logger: logger as never });
    const socket = mockSocket();
    const next = vi.fn();

    const perEventFn = middleware(socket);
    await perEventFn([SocketEvents.CODE_RUN], next);

    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        request_id: expect.stringMatching(
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
        ),
      }),
      expect.any(String),
    );
  });
});
