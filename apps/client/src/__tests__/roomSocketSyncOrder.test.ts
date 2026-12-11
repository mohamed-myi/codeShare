import { CLIENT_LOG_EVENTS, type RoomState, type UserJoinedPayload } from "@codeshare/shared";
import type { Socket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoomSocketHandlers } from "../providers/roomSocketBindings.ts";
import { initialRoomState, type RoomAction } from "../reducers/roomReducer.ts";

const BASE_SYNC: RoomState = {
  ...initialRoomState,
  roomCode: "abc-xyz",
  problemId: "p1",
  createdAt: "2026-01-01T00:00:00.000Z",
};

function syncAt(stateVersion: number, overrides: Partial<RoomState> = {}): RoomState {
  return { ...BASE_SYNC, stateVersion, ...overrides };
}

function ownJoin(): UserJoinedPayload {
  return {
    userId: "user-1",
    displayName: "Alice",
    role: "peer",
    mode: "collaboration",
    reconnectToken: "b".repeat(32),
    yjsToken: "c".repeat(32),
  };
}

function setup() {
  const dispatch = vi.fn<(action: RoomAction) => void>();
  const logger = { debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const handlers = createRoomSocketHandlers({
    dispatch,
    logger,
    roomCode: "abc-xyz",
    socket: { id: "socket-1", io: { reconnection: vi.fn() } } as unknown as Socket,
    logSessionPersistFailure: vi.fn(),
  });
  const syncs = () =>
    dispatch.mock.calls.flatMap(([action]) =>
      action.type === "ROOM_SYNC" ? [action.payload.stateVersion] : [],
    );
  const expiries = () =>
    dispatch.mock.calls.filter(([action]) => action.type === "EXECUTION_LOCK_EXPIRED").length;
  return { handlers, logger, syncs, expiries };
}

describe("room socket bindings: full room state order", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("drops a full state older than one already applied and logs it at debug level", () => {
    const { handlers, logger, syncs } = setup();

    handlers.onRoomSync(syncAt(6));
    handlers.onRoomSync(syncAt(5));
    handlers.onRoomSync(syncAt(6));

    expect(syncs()).toEqual([6, 6]);
    expect(logger.debug).toHaveBeenCalledTimes(1);
    expect(logger.debug).toHaveBeenCalledWith(
      expect.objectContaining({
        event: CLIENT_LOG_EVENTS.CLIENT_ROOM_SYNC_STALE_IGNORED,
        roomCode: "abc-xyz",
        context: { state_version: 5, applied_state_version: 6 },
      }),
    );
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("keeps the unlock time of the newer run when an older state without a run arrives", () => {
    const { handlers, expiries } = setup();

    handlers.onRoomSync(syncAt(6, { executionInProgress: true, executionStaleInMs: 5_000 }));
    handlers.onRoomSync(syncAt(5, { executionInProgress: false }));
    vi.advanceTimersByTime(5_000);

    expect(expiries()).toBe(1);
  });

  it("applies a lower version after this user's own join, but not after the partner's", () => {
    const { handlers, syncs } = setup();

    handlers.onRoomSync(syncAt(9));
    handlers.onUserJoined({ ...ownJoin(), reconnectToken: "", yjsToken: "" });
    handlers.onRoomSync(syncAt(3));
    handlers.onUserJoined(ownJoin());
    handlers.onRoomSync(syncAt(3));

    expect(syncs()).toEqual([9, 3]);
  });

  it("applies a lower version from a room created again with the same code", () => {
    const { handlers, syncs } = setup();

    handlers.onRoomSync(syncAt(9));
    handlers.onRoomSync(syncAt(1, { createdAt: "2026-01-02T00:00:00.000Z" }));

    expect(syncs()).toEqual([9, 1]);
  });
});
