import { CLIENT_LOG_EVENTS, type RoomState, SocketEvents } from "@codeshare/shared";
import type { Socket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoomSocketHandlers } from "../providers/roomSocketBindings.ts";
import { initialRoomState, type RoomAction } from "../reducers/roomReducer.ts";
import { problemLoadedAt, syncAt } from "./utils/roomOrderFixtures.ts";

const RUNNING_SYNC: RoomState = {
  ...initialRoomState,
  roomCode: "abc-xyz",
  problemId: "p1",
  executionInProgress: true,
  executionStaleInMs: 5_000,
};

function setup() {
  const dispatch = vi.fn<(action: RoomAction) => void>();
  const logger = { debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const reconnection = vi.fn();
  const handlers = createRoomSocketHandlers({
    dispatch,
    logger,
    roomCode: "abc-xyz",
    socket: { id: "socket-1", io: { reconnection } } as unknown as Socket,
    logSessionPersistFailure: vi.fn(),
  });
  const expiries = () =>
    dispatch.mock.calls.filter(([action]) => action.type === "EXECUTION_LOCK_EXPIRED").length;
  return { dispatch, logger, handlers, expiries, reconnection };
}

type Handlers = ReturnType<typeof setup>["handlers"];

describe("room socket bindings: run lock timer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("unlocks when the synced run goes stale", () => {
    const { handlers, expiries } = setup();

    handlers.onRoomSync(RUNNING_SYNC);
    vi.advanceTimersByTime(4_999);
    expect(expiries()).toBe(0);

    vi.advanceTimersByTime(1);
    expect(expiries()).toBe(1);
  });

  it.each<[string, (handlers: Handlers) => void]>([
    ["a result", (h) => h.onExecutionResult(runResult())],
    ["an error", (h) => h.onExecutionError({ errorType: "api_error", message: "Failed." })],
    ["a new start", (h) => h.onExecutionStarted({ executionType: "run" })],
    ["unmount", (h) => h.cleanup?.()],
  ])("cancels the unlock on %s", (_name, event) => {
    const { handlers, expiries } = setup();

    handlers.onRoomSync(RUNNING_SYNC);
    event(handlers);
    vi.advanceTimersByTime(10_000);

    expect(expiries()).toBe(0);
  });

  it("replaces the unlock time with a later sync", () => {
    const { handlers, expiries } = setup();

    handlers.onRoomSync(RUNNING_SYNC);
    vi.advanceTimersByTime(3_000);
    handlers.onRoomSync(RUNNING_SYNC);
    vi.advanceTimersByTime(4_999);
    expect(expiries()).toBe(0);

    vi.advanceTimersByTime(1);
    expect(expiries()).toBe(1);
  });

  it.each([
    ["no run is active", { executionInProgress: false, executionStaleInMs: undefined }],
    ["the stale time is absent", { executionStaleInMs: undefined }],
    ["the stale time is negative", { executionStaleInMs: -1 }],
  ])("sets no unlock when %s", (_name, overrides) => {
    const { handlers, expiries } = setup();

    handlers.onRoomSync({ ...RUNNING_SYNC, ...overrides });
    vi.advanceTimersByTime(60_000);

    expect(expiries()).toBe(0);
  });

  it("cancels the unlock when a later sync shows no run", () => {
    const { handlers, expiries } = setup();

    handlers.onRoomSync(RUNNING_SYNC);
    handlers.onRoomSync({
      ...RUNNING_SYNC,
      executionInProgress: false,
      executionStaleInMs: undefined,
    });
    vi.advanceTimersByTime(10_000);

    expect(expiries()).toBe(0);
  });
});

describe("room socket bindings: run start and renewal timers", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("unlocks when a started run goes stale", () => {
    const { handlers, expiries, dispatch } = setup();

    handlers.onExecutionStarted({ executionType: "run", executionStaleInMs: 5_000 });
    expect(dispatch).toHaveBeenCalledWith({
      type: "EXECUTION_STARTED",
      payload: { executionType: "run", executionStaleInMs: 5_000 },
    });
    vi.advanceTimersByTime(4_999);
    expect(expiries()).toBe(0);

    vi.advanceTimersByTime(1);
    expect(expiries()).toBe(1);
  });

  it("restarts the unlock time on each claim renewal", () => {
    const { handlers, expiries } = setup();

    handlers.onExecutionStarted({ executionType: "run", executionStaleInMs: 5_000 });
    vi.advanceTimersByTime(3_000);
    handlers.onExecutionRenewed({ executionStaleInMs: 5_000 });
    vi.advanceTimersByTime(4_999);
    expect(expiries()).toBe(0);

    vi.advanceTimersByTime(1);
    expect(expiries()).toBe(1);
  });

  it("keeps the newer run's unlock time on an error while that run is active", () => {
    const { handlers, expiries } = setup();

    handlers.onExecutionStarted({ executionType: "run", executionStaleInMs: 5_000 });
    handlers.onExecutionError({
      errorType: "api_error",
      message: "Execution was cancelled because another run started.",
      isRunStillActive: true,
    });
    vi.advanceTimersByTime(5_000);

    expect(expiries()).toBe(1);
  });

  it.each<[string, (handlers: Handlers) => void, string]>([
    [
      "start",
      (h) => h.onExecutionStarted({ executionType: "debug" }),
      SocketEvents.EXECUTION_STARTED,
    ],
    [
      "renewal",
      (h) => h.onExecutionRenewed({ executionStaleInMs: -1 }),
      SocketEvents.EXECUTION_RENEWED,
    ],
  ])("logs and drops an invalid %s and keeps the timer", (_name, event, socketEvent) => {
    const { handlers, dispatch, logger, expiries } = setup();

    handlers.onRoomSync(RUNNING_SYNC);
    dispatch.mockClear();
    event(handlers);
    vi.advanceTimersByTime(5_000);

    expect(dispatch.mock.calls).toEqual([[{ type: "EXECUTION_LOCK_EXPIRED" }]]);
    expect(expiries()).toBe(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        event: CLIENT_LOG_EVENTS.CLIENT_SOCKET_PAYLOAD_INVALID,
        context: { socket_event: socketEvent },
      }),
    );
  });
});

describe("room socket bindings: solution reveal", () => {
  it.each([
    { solution: "def solve(): pass", problemId: "p1" },
    // Older servers send no problemId.
    { solution: "def solve(): pass" },
  ])("dispatches a valid reveal %j", (payload) => {
    const { handlers, dispatch } = setup();

    handlers.onSolutionRevealed(payload);

    expect(dispatch).toHaveBeenCalledWith({ type: "SOLUTION_REVEALED", payload });
  });

  it.each([
    { problemId: "p1" },
    { solution: 42, problemId: "p1" },
    null,
  ])("logs and drops an invalid reveal %j", (payload) => {
    const { handlers, dispatch, logger } = setup();

    handlers.onSolutionRevealed(payload);

    expect(dispatch).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        event: CLIENT_LOG_EVENTS.CLIENT_SOCKET_PAYLOAD_INVALID,
        context: { socket_event: SocketEvents.SOLUTION_REVEALED },
      }),
    );
  });
});

describe("room socket bindings: solution reveal notice", () => {
  function setupWithNotify() {
    const notify = vi.fn();
    const handlers = createRoomSocketHandlers({
      dispatch: vi.fn(),
      logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
      roomCode: "abc-xyz",
      socket: { id: "socket-1", io: { reconnection: vi.fn() } } as unknown as Socket,
      logSessionPersistFailure: vi.fn(),
      notify,
    });
    return { handlers, notify };
  }

  it("notifies once for a reveal of the problem shown", () => {
    const { handlers, notify } = setupWithNotify();
    handlers.onRoomSync(syncAt(1, { problemId: "p1" }));

    handlers.onSolutionRevealed({ solution: "x", problemId: "p1", stateVersion: 2 });

    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith({ kind: "info", text: expect.stringMatching(/solution/) });
  });

  it("does not notify for a reveal sent before a later problem change", () => {
    const { handlers, notify } = setupWithNotify();
    handlers.onRoomSync(syncAt(1, { problemId: "p1" }));
    handlers.onProblemLoaded(problemLoadedAt(5, "p2"));
    notify.mockClear();

    handlers.onSolutionRevealed({ solution: "x", problemId: "p1", stateVersion: 3 });

    expect(notify).not.toHaveBeenCalled();
  });

  it("does not notify for an invalid reveal", () => {
    const { handlers, notify } = setupWithNotify();

    handlers.onSolutionRevealed({ solution: 42 });

    expect(notify).not.toHaveBeenCalled();
  });
});

function runResult() {
  return { type: "run" as const, passed: 1, total: 1, cases: [], userStdout: "" };
}

describe("room socket bindings: room closed", () => {
  it("stops reconnecting and marks the room closed", () => {
    const { handlers, dispatch, reconnection } = setup();

    handlers.onRoomClosed({ reason: "This room has closed." });

    expect(reconnection).toHaveBeenCalledWith(false);
    expect(dispatch).toHaveBeenCalledWith({
      type: "ROOM_CLOSED",
      payload: { reason: "This room has closed." },
    });
  });

  it("logs and drops an invalid notice", () => {
    const { handlers, dispatch, reconnection, logger } = setup();

    handlers.onRoomClosed({ reason: "" });

    expect(reconnection).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        event: CLIENT_LOG_EVENTS.CLIENT_SOCKET_PAYLOAD_INVALID,
        context: { socket_event: SocketEvents.ROOM_CLOSED },
      }),
    );
  });
});
