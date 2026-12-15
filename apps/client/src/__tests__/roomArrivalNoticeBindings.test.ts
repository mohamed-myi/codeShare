import type { UserJoinedPayload } from "@codeshare/shared";
import type { Socket } from "socket.io-client";
import { describe, expect, it, vi } from "vitest";
import { createRoomSocketHandlers } from "../providers/roomSocketBindings.ts";
import { type ClientRoomState, initialRoomState, roomReducer } from "../reducers/roomReducer.ts";
import { joinedAt, syncAt } from "./utils/roomOrderFixtures.ts";

// AC-L26b with R-8, R-11 and R-13: a partner who takes a new seat is announced once with a
// polite notice. A reconnect, the person's own join, a stale event and a room sync are not.

vi.mock("../lib/testControls.ts", () => ({ getJoinAckDelayMs: () => 0 }));

const NOTICE = { kind: "info", text: "Blair joined the room" };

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

/** The broadcast the others get when Blair joins. */
function partnerJoined(
  stateVersion: number,
  extra: Partial<Omit<UserJoinedPayload, "isArrival">> & { isArrival?: unknown } = {},
): UserJoinedPayload {
  return {
    ...joinedAt(stateVersion, false),
    userId: "user-2",
    displayName: "Blair",
    ...extra,
  } as UserJoinedPayload;
}

function joinedNotices(notify: ReturnType<typeof vi.fn>) {
  return notify.mock.calls.filter(([notice]) =>
    String((notice as { text?: unknown })?.text ?? "").includes("joined the room"),
  );
}

describe("AC-L26b: arrival notice from user:joined", () => {
  it("tells this person once when the partner takes a new seat", () => {
    const { handlers, notify, state } = setup();
    handlers.onUserJoined(joinedAt(1, true));

    handlers.onUserJoined(partnerJoined(2, { isArrival: true }));

    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(NOTICE);
    expect(state().users.map((user) => user.id)).toContain("user-2");
  });

  it("gives no notice when the partner reconnects or reloads with their token", () => {
    const { handlers, notify, state } = setup();
    handlers.onUserJoined(joinedAt(1, true));

    handlers.onUserJoined(partnerJoined(2, { isArrival: true }));
    handlers.onUserLeft({ userId: "user-2", stateVersion: 3 });
    handlers.onUserJoined(partnerJoined(4, { isArrival: false }));

    expect(joinedNotices(notify)).toHaveLength(1);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(NOTICE);
    expect(state().users.find((user) => user.id === "user-2")?.connected).toBe(true);
  });

  it("gives no notice when isArrival is missing, as from an older instance", () => {
    const { handlers, notify } = setup();
    handlers.onUserJoined(joinedAt(1, true));
    const legacy = partnerJoined(2);
    delete (legacy as { isArrival?: unknown }).isArrival;

    handlers.onUserJoined(legacy);
    // A real arrival afterwards is still announced, so the missing field is what stops it.
    handlers.onUserJoined({ ...partnerJoined(3, { isArrival: true }), displayName: "Casey" });

    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith({ kind: "info", text: "Casey joined the room" });
  });

  it.each([
    ["text", "true"],
    ["a number", 1],
  ])("gives no notice when isArrival is %s", (_label, isArrival) => {
    const { handlers, notify } = setup();
    handlers.onUserJoined(joinedAt(1, true));

    handlers.onUserJoined(partnerJoined(2, { isArrival }));
    handlers.onUserJoined({
      ...partnerJoined(3, { isArrival: true }),
      userId: "user-3",
      displayName: "Casey",
    });

    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith({ kind: "info", text: "Casey joined the room" });
  });

  it("gives no notice for this person's own join, even with isArrival: true", () => {
    const { handlers, notify } = setup();

    handlers.onUserJoined({ ...joinedAt(1, true), isArrival: true } as UserJoinedPayload);
    handlers.onUserJoined(partnerJoined(2, { isArrival: true }));

    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(NOTICE);
    expect(notify).not.toHaveBeenCalledWith({ kind: "info", text: "Alice joined the room" });
  });

  it("gives no notice for an arrival older than the current users list", () => {
    const { handlers, notify } = setup();
    handlers.onUserJoined(joinedAt(1, true));
    handlers.onRoomSync(
      syncAt(5, {
        users: [
          { id: "user-1", displayName: "Alice", role: "peer", connected: true },
          { id: "user-2", displayName: "Blair", role: "peer", connected: true },
        ],
      }),
    );

    handlers.onUserJoined(partnerJoined(4, { isArrival: true }));
    handlers.onUserJoined({
      ...partnerJoined(6, { isArrival: true }),
      userId: "user-3",
      displayName: "Casey",
    });

    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith({ kind: "info", text: "Casey joined the room" });
  });

  it("gives no notice for a room sync that lists a new user", () => {
    const { handlers, notify } = setup();
    handlers.onUserJoined(joinedAt(1, true));

    handlers.onRoomSync(
      syncAt(3, {
        users: [
          { id: "user-1", displayName: "Alice", role: "peer", connected: true },
          { id: "user-2", displayName: "Blair", role: "peer", connected: true },
        ],
      }),
    );
    handlers.onUserJoined({
      ...partnerJoined(4, { isArrival: true }),
      userId: "user-3",
      displayName: "Casey",
    });

    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith({ kind: "info", text: "Casey joined the room" });
  });

  it.each([
    ["an empty name", ""],
    ["a name of only spaces", "   "],
    ["a name over 30 characters", "z".repeat(31)],
  ])("gives no notice for an arrival with %s", (_label, displayName) => {
    const { handlers, notify } = setup();
    handlers.onUserJoined(joinedAt(1, true));

    handlers.onUserJoined(partnerJoined(2, { isArrival: true, displayName }));
    handlers.onUserJoined({
      ...partnerJoined(3, { isArrival: true }),
      userId: "user-3",
      displayName: "Casey",
    });

    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith({ kind: "info", text: "Casey joined the room" });
  });
});
