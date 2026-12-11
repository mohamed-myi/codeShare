import { CLIENT_LOG_EVENTS, type RoomState, SocketEvents } from "@codeshare/shared";
import type { Socket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoomSocketHandlers } from "../providers/roomSocketBindings.ts";
import { initialRoomState, type RoomAction } from "../reducers/roomReducer.ts";

const RUNNING_SYNC: RoomState = {
  ...initialRoomState,
  roomCode: "abc-xyz",
  problemId: "p1",
  executionInProgress: true,
  executionStaleInMs: 5_000,
};

function setup() {
  const dispatch = vi.fn<(action: RoomAction) => void>();
  const logger = { warn: vi.fn(), error: vi.fn() };
  const handlers = createRoomSocketHandlers({
    dispatch,
    logger,
    roomCode: "abc-xyz",
    socket: { id: "socket-1" } as Socket,
    logSessionPersistFailure: vi.fn(),
  });
  const expiries = () =>
    dispatch.mock.calls.filter(([action]) => action.type === "EXECUTION_LOCK_EXPIRED").length;
  return { dispatch, logger, handlers, expiries };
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

describe("room socket bindings: solution reveal", () => {
  it("dispatches a valid reveal", () => {
    const { handlers, dispatch } = setup();

    handlers.onSolutionRevealed({ solution: "def solve(): pass", problemId: "p1" });

    expect(dispatch).toHaveBeenCalledWith({
      type: "SOLUTION_REVEALED",
      payload: { solution: "def solve(): pass", problemId: "p1" },
    });
  });

  it.each([
    { solution: "def solve(): pass" },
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

function runResult() {
  return { type: "run" as const, passed: 1, total: 1, cases: [], userStdout: "" };
}
