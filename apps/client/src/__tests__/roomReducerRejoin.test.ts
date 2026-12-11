import { SocketEvents, type UserJoinedPayload } from "@codeshare/shared";
import { describe, expect, it } from "vitest";
import { type ClientRoomState, initialRoomState, roomReducer } from "../reducers/roomReducer.ts";

const HELD = "This session is already open in another tab.";

function rejoining(): ClientRoomState {
  return roomReducer({ ...initialRoomState, lastError: "Old error." }, { type: "JOIN_RETRYING" });
}

describe("roomReducer: rejoin while the seat is held", () => {
  it("shows the rejoin in place of an error", () => {
    expect(rejoining()).toMatchObject({ isRejoining: true, lastError: null });
  });

  it("shows the refusal with a reload once the retries run out", () => {
    const state = roomReducer(rejoining(), {
      type: "JOIN_RETRY_EXHAUSTED",
      payload: { reason: HELD },
    });

    expect(state).toMatchObject({ isRejoining: false, isReloadNeeded: true, lastError: HELD });
  });

  it("ends the rejoin when this user joins", () => {
    const joined = {
      userId: "user-1",
      displayName: "Alice",
      role: "peer",
      reconnectToken: "b".repeat(32),
    } as UserJoinedPayload;

    const state = roomReducer(rejoining(), { type: "USER_JOINED", payload: joined });

    expect(state).toMatchObject({ isRejoining: false, isReloadNeeded: false });
  });

  it("ends the rejoin on another join rejection but not on a rejected room event", () => {
    const runRejected = roomReducer(rejoining(), {
      type: "EVENT_REJECTED",
      payload: { event: SocketEvents.CODE_RUN, reason: "Not in the room." },
    });
    const joinRejected = roomReducer(rejoining(), {
      type: "EVENT_REJECTED",
      payload: { event: SocketEvents.USER_JOIN, reason: "Room not found." },
    });

    expect(runRejected.isRejoining).toBe(true);
    expect(joinRejected).toMatchObject({ isRejoining: false, lastError: "Room not found." });
  });

  it("ends the rejoin when the room closes", () => {
    const state = roomReducer(rejoining(), {
      type: "ROOM_CLOSED",
      payload: { reason: "This room has closed." },
    });

    expect(state.isRejoining).toBe(false);
  });
});
