import type { RoomState } from "@codeshare/shared";
import { describe, expect, it } from "vitest";
import { type ClientRoomState, initialRoomState, roomReducer } from "../reducers/roomReducer.ts";
import { problemLoadedAt, setupOrderedRoom, syncAt } from "./utils/roomOrderFixtures.ts";

// Edge cases of the hint list and the streaming buffer (d03-hint-history: AC-M3a, AC-XD3a,
// AC-M9a, AC-M9c) that the acceptance tests don't reach.

const onP1: ClientRoomState = { ...initialRoomState, problemId: "p1" };

function sync(state: ClientRoomState, overrides: Partial<RoomState>): ClientRoomState {
  return roomReducer(state, { type: "ROOM_SYNC", payload: syncAt(5, overrides) });
}

describe("hint list from room state", () => {
  it("keeps the list when an older server leaves hintTexts out", () => {
    const state = { ...onP1, hintTexts: ["Use a map."] };

    const next = sync(state, { problemId: "p1", hintsUsed: 1 });

    expect(next.hintTexts).toEqual(["Use a map."]);
  });

  it("empties the list when an older server's room state names a new problem", () => {
    const state = { ...onP1, hintTexts: ["Use a map."], announcedHint: { number: 1, text: "x" } };

    const next = sync(state, { problemId: "p2" });

    expect(next.hintTexts).toEqual([]);
    expect(next.announcedHint).toBeNull();
  });

  it("drops the streamed text when room state says no stream is running", () => {
    const state = { ...onP1, isHintStreaming: true, streamingHintText: "Think " };

    const next = sync(state, { problemId: "p1", hintStreamActive: false });

    expect(next.streamingHintText).toBe("");
  });

  it("keeps the streamed text while room state says the stream still runs", () => {
    const state = { ...onP1, isHintStreaming: true, streamingHintText: "Think " };

    const next = sync(state, { problemId: "p1", hintStreamActive: true });

    expect(next.streamingHintText).toBe("Think ");
  });

  it("never sets the announcement or moves the tab", () => {
    const next = sync(onP1, { problemId: "p1", hintsUsed: 2, hintTexts: ["a", "b"] });

    expect(next.announcedHint).toBeNull();
    expect(next.hintShownCount).toBe(0);
  });
});

describe("hint events", () => {
  it("drops the streamed text on a stale hint:error too", () => {
    const state = { ...onP1, isHintStreaming: true, streamingHintText: "Blocked" };

    const next = roomReducer(state, {
      type: "HINT_ERROR",
      payload: { message: "Generated hint was blocked by the output policy." },
      isStale: true,
    });

    expect(next.streamingHintText).toBe("");
  });

  it("announces a stale hint:done under its place in the newer list", () => {
    const state = { ...onP1, hintsUsed: 2, hintTexts: ["First.", "Second."] };

    const next = roomReducer(state, {
      type: "HINT_DONE",
      payload: { fullHint: "Second.", hintsRemaining: 0, problemId: "p1", stateVersion: 4 },
      isStale: true,
    });

    expect(next.hintTexts).toEqual(["First.", "Second."]);
    expect(next.announcedHint).toEqual({ number: 2, text: "Second." });
    expect(next.hintShownCount).toBe(1);
  });

  it("doesn't move the tab for a stale hint:done whose stream already did", () => {
    const streamed = roomReducer(onP1, { type: "HINT_CHUNK", payload: { text: "Streamed." } });
    const state = { ...streamed, hintTexts: ["Streamed."] };

    const next = roomReducer(state, {
      type: "HINT_DONE",
      payload: { fullHint: "Streamed.", hintsRemaining: 1, problemId: "p1", stateVersion: 4 },
      isStale: true,
    });

    expect(next.hintShownCount).toBe(1);
    expect(next.streamingHintText).toBe("");
  });

  it("doesn't move the tab again when a newer room state ended the stream before its hint:done", () => {
    const room = setupOrderedRoom();
    room.handlers.onRoomSync(syncAt(3, { problemId: "p1", hintsUsed: 0, hintTexts: [] }));
    room.handlers.onHintChunk({ text: "Think " });
    expect(room.state().hintShownCount).toBe(1);

    room.handlers.onRoomSync(
      syncAt(5, { problemId: "p1", hintsUsed: 1, hintStreamActive: false, hintTexts: ["Think."] }),
    );
    room.handlers.onHintDone({
      fullHint: "Think.",
      hintsRemaining: 1,
      problemId: "p1",
      stateVersion: 4,
    });

    expect(room.state().streamingHintText).toBe("");
    expect(room.state().hintShownCount).toBe(1);
    expect(room.state().announcedHint).toEqual({ number: 1, text: "Think." });
  });

  it("moves the tab for the next stored hint after a stream's hint:done", () => {
    const streamed = roomReducer(onP1, { type: "HINT_CHUNK", payload: { text: "A." } });
    const done = roomReducer(streamed, {
      type: "HINT_DONE",
      payload: { fullHint: "A.", hintsRemaining: 1, problemId: "p1", stateVersion: 4 },
    });

    const next = roomReducer(done, {
      type: "HINT_DONE",
      payload: { fullHint: "B.", hintsRemaining: 0, problemId: "p1", stateVersion: 6 },
    });

    expect(done.hintShownCount).toBe(1);
    expect(next.hintShownCount).toBe(2);
  });

  it("moves the tab for a stored hint after a stream that a hint:error ended", () => {
    const streamed = roomReducer(onP1, { type: "HINT_CHUNK", payload: { text: "Blo" } });
    const failed = roomReducer(streamed, { type: "HINT_ERROR", payload: { message: "Failed." } });

    const next = roomReducer(failed, {
      type: "HINT_DONE",
      payload: { fullHint: "Stored.", hintsRemaining: 0, problemId: "p1", stateVersion: 6 },
    });

    expect(next.hintShownCount).toBe(2);
  });

  it("clears the list, the stream and the announcement on a new problem load", () => {
    const state = {
      ...onP1,
      hintTexts: ["Old."],
      streamingHintText: "Partial",
      announcedHint: { number: 1, text: "Old." },
    };

    const next = roomReducer(state, { type: "PROBLEM_LOADED", payload: problemLoadedAt(6, "p2") });

    expect(next.hintTexts).toEqual([]);
    expect(next.streamingHintText).toBe("");
    expect(next.announcedHint).toBeNull();
  });
});
