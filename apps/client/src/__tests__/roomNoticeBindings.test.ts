import { SocketEvents } from "@codeshare/shared";
import type { Socket } from "socket.io-client";
import { describe, expect, it, vi } from "vitest";
import { createRoomSocketHandlers } from "../providers/roomSocketBindings.ts";
import { type ClientRoomState, initialRoomState, roomReducer } from "../reducers/roomReducer.ts";
import { joinedAt, problemLoadedAt, syncAt } from "./utils/roomOrderFixtures.ts";

vi.mock("../lib/testControls.ts", () => ({ getJoinAckDelayMs: () => 0 }));

function setup() {
  let state: ClientRoomState = initialRoomState;
  const notify = vi.fn();
  const handlers = createRoomSocketHandlers({
    dispatch: (action) => {
      state = roomReducer(state, action);
    },
    notify,
    logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
    roomCode: "abc-xyz",
    socket: { id: "socket-1", io: { reconnection: vi.fn() } } as unknown as Socket,
    logSessionPersistFailure: vi.fn(),
  });
  return { handlers, notify, state: () => state };
}

const pick = { pickedBy: "Alex", isSwitch: true, isEditorReset: true };

describe("room notices from socket events", () => {
  it("shows no notice and moves nobody for a pick older than the problem shown", () => {
    const { handlers, notify, state } = setup();
    handlers.onRoomSync(syncAt(5, { problemId: "p2" }));
    handlers.onProblemLoaded({ ...problemLoadedAt(4, "p1"), ...pick });

    expect(notify).not.toHaveBeenCalled();
    expect(state().problemPickCount).toBe(0);
  });

  it("counts each real pick, so the shell moves on every one", () => {
    const { handlers, notify, state } = setup();
    handlers.onProblemLoaded({ ...problemLoadedAt(2, "p1"), ...pick, isSwitch: false });
    handlers.onProblemLoaded({ ...problemLoadedAt(3, "p2"), ...pick });

    expect(state().problemPickCount).toBe(2);
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it("shows no hint notice for a stale request or an invalid name", () => {
    const { handlers, notify, state } = setup();
    const request = {
      requestId: "r",
      expiresInMs: 30000,
      requestedBy: "user-2",
      displayName: "",
      hintsUsed: 0,
      hintLimit: 2,
    };
    handlers.onRoomSync(syncAt(5));
    handlers.onHintPending({ ...request, displayName: "Bob", stateVersion: 4 });
    handlers.onHintPending({ ...request, stateVersion: 6 });

    expect(notify).not.toHaveBeenCalled();
    expect(state().hintRequestNotice).toBeNull();
  });

  it("doesn't tell the requester about their own hint request, but tells the partner", () => {
    const own = setup();
    const partner = setup();
    const request = {
      requestId: "r",
      expiresInMs: 30000,
      requestedBy: "user-1",
      displayName: "Alice",
      hintsUsed: 0,
      hintLimit: 2,
      stateVersion: 3,
    };
    own.handlers.onUserJoined(joinedAt(1, true));
    partner.handlers.onUserJoined({ ...joinedAt(1, true), userId: "user-2", displayName: "Bob" });
    own.handlers.onHintPending(request);
    partner.handlers.onHintPending(request);

    expect(own.notify).not.toHaveBeenCalled();
    expect(own.state().hintRequestNotice).toBeNull();
    expect(partner.state().hintRequestNotice).toEqual({ requestId: "r", name: "Alice" });
  });

  it("announces a request whose first copy had an invalid name once a valid copy arrives", () => {
    const { handlers, notify, state } = setup();
    const request = {
      requestId: "r",
      expiresInMs: 30000,
      requestedBy: "user-2",
      hintsUsed: 0,
      hintLimit: 2,
    };
    handlers.onHintPending({ ...request, displayName: "", stateVersion: 3 });
    handlers.onHintPending({ ...request, displayName: "Bob", stateVersion: 4 });
    const notice = state().hintRequestNotice;
    handlers.onHintPending({ ...request, displayName: "Bob", stateVersion: 5 });
    expect(notify).not.toHaveBeenCalled();
    expect(state().hintRequestNotice).toBe(notice);
    expect(notice).toEqual({ requestId: "r", name: "Bob" });
  });

  it("drops a synced run starter that breaks the display name rules", () => {
    const { handlers, state } = setup();
    handlers.onRoomSync(
      syncAt(2, {
        executionInProgress: true,
        executionStartedBy: { displayName: "x".repeat(31), executionType: "run" },
      }),
    );

    expect(state().executionStartedBy).toBeNull();
    expect(state().executionInProgress).toBe(true);
  });

  it.each([
    ["an execution error", SocketEvents.EXECUTION_ERROR],
    ["the lock timing out", "lock"],
  ])("clears who is running after %s", (_label, ending) => {
    const { handlers, state } = setup();
    handlers.onExecutionStarted({ executionType: "run", startedBy: "Alex", stateVersion: 2 });
    expect(state().executionStartedBy).toEqual({ displayName: "Alex", executionType: "run" });

    if (ending === "lock") {
      expect(
        roomReducer(state(), { type: "EXECUTION_LOCK_EXPIRED" }).executionStartedBy,
      ).toBeNull();
      return;
    }
    handlers.onExecutionError({ errorType: "timeout", message: "boom", stateVersion: 3 });
    expect(state().executionStartedBy).toBeNull();
  });
});
