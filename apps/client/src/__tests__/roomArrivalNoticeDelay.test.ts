import type { UserJoinedPayload } from "@codeshare/shared";
import type { Socket } from "socket.io-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRoomSocketHandlers } from "../providers/roomSocketBindings.ts";
import { joinedAt } from "./utils/roomOrderFixtures.ts";

// AC-L26b: the arrival notice fires when the event is handled, not after the join ack delay.

vi.mock("../lib/testControls.ts", () => ({ getJoinAckDelayMs: () => 500 }));

afterEach(() => {
  vi.useRealTimers();
});

describe("AC-L26b: arrival notice with a join ack delay", () => {
  it("notifies at once and still applies the join after the delay", () => {
    vi.useFakeTimers();
    const notify = vi.fn();
    const dispatch = vi.fn();
    const handlers = createRoomSocketHandlers({
      dispatch,
      notify,
      logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
      roomCode: "abc-xyz",
      socket: { id: "socket-1", io: { reconnection: vi.fn() } } as unknown as Socket,
      logSessionPersistFailure: vi.fn(),
    });

    handlers.onUserJoined({
      ...joinedAt(2, false),
      userId: "user-2",
      displayName: "  Blair  ",
      isArrival: true,
    } as UserJoinedPayload);

    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith({ kind: "info", text: "Blair joined the room" });
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "USER_JOINED" }));

    vi.advanceTimersByTime(500);
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "USER_JOINED" }));
    expect(notify).toHaveBeenCalledTimes(1);
  });
});
