import {
  type EventRejectedPayload,
  JOIN_REJECTION_CODES,
  SocketEvents,
  type UserJoinedPayload,
} from "@codeshare/shared";
import type { Socket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JOIN_RETRY_LIMIT_MS } from "../providers/joinRetry.ts";
import { createRoomSocketHandlers } from "../providers/roomSocketBindings.ts";
import type { RoomAction } from "../reducers/roomReducer.ts";

const TOKEN = "a".repeat(32);
const SEAT_HELD: EventRejectedPayload = {
  event: SocketEvents.USER_JOIN,
  reason: "This session is already open in another tab.",
  code: JOIN_REJECTION_CODES.SESSION_ACTIVE,
};
// Every retry waits less than this.
const MAX_RETRY_WAIT_MS = 3_000;

function setup(roomCode = "abc-xyz") {
  const dispatch = vi.fn<(action: RoomAction) => void>();
  const emit = vi.fn();
  const socket = { id: "socket-1", connected: true, emit, io: { reconnection: vi.fn() } };
  const handlers = createRoomSocketHandlers({
    dispatch,
    logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
    roomCode,
    socket: socket as unknown as Socket,
    logSessionPersistFailure: vi.fn(),
  });
  const joins = () =>
    emit.mock.calls.filter(([event]) => event === SocketEvents.USER_JOIN).map(([, body]) => body);
  const dispatched = (type: RoomAction["type"]) =>
    dispatch.mock.calls.filter(([action]) => action.type === type).map(([action]) => action);
  return { handlers, joins, dispatched };
}

function ownJoin(): UserJoinedPayload {
  return {
    userId: "user-1",
    displayName: "Alice",
    role: "peer",
    mode: "collaboration",
    reconnectToken: "b".repeat(32),
    yjsToken: "c".repeat(32),
  } as UserJoinedPayload;
}

describe("room socket bindings: join retry while the seat is held", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.setItem("displayName", "Alice");
    sessionStorage.setItem("reconnectToken:abc-xyz", TOKEN);
  });

  afterEach(() => {
    vi.useRealTimers();
    sessionStorage.clear();
  });

  it("leaves the first room’s session intact through a second join and a Yjs rotation", () => {
    const first = setup("ABC-XYZ");
    first.handlers.onConnect();
    first.handlers.onUserJoined(ownJoin());
    const second = setup("def-ghi");
    second.handlers.onConnect();
    expect(second.joins()).toEqual([{ displayName: "Alice" }]);
    second.handlers.onUserJoined({
      ...ownJoin(),
      reconnectToken: "another-token",
      yjsToken: "another-yjs-token",
    });
    second.handlers.onYjsTokenRotated({ yjsToken: "rotated" });
    const back = setup("abc-xyz");
    back.handlers.onConnect();
    expect(back.joins()).toEqual([
      { displayName: "Alice", reconnectToken: ownJoin().reconnectToken },
    ]);
    expect(sessionStorage.getItem("yjsToken:abc-xyz")).toEqual(ownJoin().yjsToken);
    expect(sessionStorage.getItem("yjsToken:def-ghi")).toEqual("rotated");
  });
  it("retries a token rejoin with the same token until it joins, showing it reconnects", () => {
    const { handlers, joins, dispatched } = setup();
    handlers.onConnect();

    handlers.onEventRejected(SEAT_HELD);
    vi.advanceTimersByTime(1_999);
    expect(joins()).toHaveLength(1);
    vi.advanceTimersByTime(MAX_RETRY_WAIT_MS - 1_999);
    handlers.onEventRejected(SEAT_HELD);
    vi.advanceTimersByTime(MAX_RETRY_WAIT_MS);

    expect(joins()).toEqual([
      { displayName: "Alice", reconnectToken: TOKEN },
      { displayName: "Alice", reconnectToken: TOKEN },
      { displayName: "Alice", reconnectToken: TOKEN },
    ]);
    expect(dispatched("JOIN_RETRYING")).toHaveLength(2);
    expect(dispatched("EVENT_REJECTED")).toHaveLength(0);

    handlers.onUserJoined(ownJoin());
    vi.advanceTimersByTime(JOIN_RETRY_LIMIT_MS);
    expect(joins()).toHaveLength(3);
  });

  it("gives up at the limit and asks for a reload", () => {
    const { handlers, joins, dispatched } = setup();
    handlers.onConnect();

    const startedAt = Date.now();
    while (dispatched("JOIN_RETRY_EXHAUSTED").length === 0 && Date.now() - startedAt < 60_000) {
      handlers.onEventRejected(SEAT_HELD);
      vi.advanceTimersByTime(MAX_RETRY_WAIT_MS);
    }
    const elapsedMs = Date.now() - startedAt;
    const retries = joins().length - 1;
    vi.advanceTimersByTime(JOIN_RETRY_LIMIT_MS);

    expect(elapsedMs).toBeLessThanOrEqual(JOIN_RETRY_LIMIT_MS + 2 * MAX_RETRY_WAIT_MS);
    expect(retries).toBeGreaterThanOrEqual(9);
    expect(retries).toBeLessThanOrEqual(15);
    expect(joins()).toHaveLength(retries + 1);
    expect(dispatched("JOIN_RETRY_EXHAUSTED")).toEqual([
      { type: "JOIN_RETRY_EXHAUSTED", payload: { reason: SEAT_HELD.reason } },
    ]);
  });

  it("never retries a first join without a token", () => {
    sessionStorage.removeItem("reconnectToken:abc-xyz");
    sessionStorage.setItem("reconnectToken", TOKEN);
    sessionStorage.setItem("reconnectToken:def-ghi", TOKEN);
    const { handlers, joins, dispatched } = setup();
    handlers.onConnect();

    handlers.onEventRejected(SEAT_HELD);
    vi.advanceTimersByTime(JOIN_RETRY_LIMIT_MS);

    expect(joins()).toEqual([{ displayName: "Alice" }]);
    expect(dispatched("JOIN_FAILED")).toHaveLength(1);
    expect(dispatched("JOIN_RETRYING")).toHaveLength(0);
  });

  it.each<[string, (handlers: ReturnType<typeof setup>["handlers"]) => void]>([
    [
      "another join rejection",
      (h) => h.onEventRejected({ event: SocketEvents.USER_JOIN, reason: "Room not found." }),
    ],
    ["a closed room", (h) => h.onRoomClosed({ reason: "This room has closed." })],
    ["unmount", (h) => h.cleanup?.()],
  ])("stops retrying on %s", (_name, event) => {
    const { handlers, joins } = setup();
    handlers.onConnect();
    handlers.onEventRejected(SEAT_HELD);

    event(handlers);
    vi.advanceTimersByTime(JOIN_RETRY_LIMIT_MS);

    expect(joins()).toHaveLength(1);
  });
});
