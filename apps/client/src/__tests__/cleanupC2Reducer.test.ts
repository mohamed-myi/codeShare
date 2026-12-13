// Cleanup group c2: the reducer actions that clear an error.
import { SocketEvents } from "@codeshare/shared";
import { describe, expect, it } from "vitest";
import { initialRoomState, roomReducer } from "../reducers/roomReducer.ts";

describe("ERROR_DISMISSED", () => {
  it("clears lastError", () => {
    const rejected = roomReducer(initialRoomState, {
      type: "EVENT_REJECTED",
      payload: { event: SocketEvents.CODE_RUN, reason: "Too many runs." },
    });
    expect(rejected.lastError).toBe("Too many runs.");

    const next = roomReducer(rejected, { type: "ERROR_DISMISSED" });

    expect(next.lastError).toBeNull();
  });

  it("keeps the reload flag, so a later error still offers Reload", () => {
    const state = { ...initialRoomState, lastError: "Reload.", isReloadNeeded: true };

    expect(roomReducer(state, { type: "ERROR_DISMISSED" }).isReloadNeeded).toBe(true);
  });

  it("returns the same state when there is no error", () => {
    expect(roomReducer(initialRoomState, { type: "ERROR_DISMISSED" })).toBe(initialRoomState);
  });
});

describe("INTERVIEWER_ERROR_CLEARED", () => {
  it("clears interviewerError, so the same text sets it again", () => {
    const refused = roomReducer(initialRoomState, {
      type: "INTERVIEWER_ERROR",
      payload: { message: "Not now." },
    });

    const cleared = roomReducer(refused, { type: "INTERVIEWER_ERROR_CLEARED" });
    expect(cleared.interviewerError).toBeNull();

    const again = roomReducer(cleared, {
      type: "INTERVIEWER_ERROR",
      payload: { message: "Not now." },
    });
    expect(again.interviewerError).toBe("Not now.");
    expect(again).not.toBe(cleared);
  });

  it("returns the same state when there is no error", () => {
    expect(roomReducer(initialRoomState, { type: "INTERVIEWER_ERROR_CLEARED" })).toBe(
      initialRoomState,
    );
  });
});
