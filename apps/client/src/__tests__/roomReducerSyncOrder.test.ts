import type { RoomState, UserJoinedPayload } from "@codeshare/shared";
import { describe, expect, it } from "vitest";
import { type ClientRoomState, initialRoomState, roomReducer } from "../reducers/roomReducer.ts";

const CREATED_AT = "2026-01-01T00:00:00.000Z";

function sync(stateVersion: number | undefined, overrides: Partial<RoomState> = {}): RoomState {
  return {
    roomCode: "abc-xyz",
    mode: "collaboration",
    maxUsers: 2,
    users: [],
    problemId: "p1",
    language: "python",
    hintsUsed: 0,
    hintLimit: 2,
    pendingHintRequest: null,
    hintStreamActive: false,
    customTestCases: [],
    submissionsUsed: 0,
    submissionLimit: 20,
    executionInProgress: false,
    isEditorResetPending: false,
    interviewerEnabled: false,
    createdAt: CREATED_AT,
    lastActivityAt: CREATED_AT,
    ...(stateVersion === undefined ? {} : { stateVersion }),
    ...overrides,
  };
}

function applySyncs(...syncs: RoomState[]): ClientRoomState {
  return syncs.reduce<ClientRoomState>(
    (state, payload) => roomReducer(state, { type: "ROOM_SYNC", payload }),
    initialRoomState,
  );
}

function joined(reconnectToken: string): UserJoinedPayload {
  return {
    userId: "user-1",
    displayName: "Alice",
    role: "peer",
    mode: "collaboration",
    reconnectToken,
    yjsToken: reconnectToken,
  };
}

const PENDING_HINT = { requestedBy: "user-1", requestedAt: CREATED_AT, requestId: "req-1" };

describe("roomReducer: full room state order", () => {
  it("ignores a full state older than one already applied", () => {
    const newer = applySyncs(sync(5, { hintsUsed: 2 }));

    const after = roomReducer(newer, { type: "ROOM_SYNC", payload: sync(4, { hintsUsed: 1 }) });

    expect(after).toBe(newer);
  });

  it("applies a full state with the same version again", () => {
    const failed = roomReducer(applySyncs(sync(5)), {
      type: "PROBLEM_ERROR",
      payload: { message: "Failed." },
    });

    const state = roomReducer(failed, { type: "ROOM_SYNC", payload: sync(5) });

    expect(state).not.toBe(failed);
    expect(state).toMatchObject({ lastError: null, lastStateVersion: 5 });
  });

  it("applies a full state without a version, and still drops an older versioned one", () => {
    const state = applySyncs(sync(5), sync(undefined, { hintsUsed: 2 }), sync(4, { hintsUsed: 0 }));

    expect(state.hintsUsed).toBe(2);
    expect(state.lastStateVersion).toBe(5);
  });

  it.each([
    ["negative", -1],
    ["fractional", 3.5],
  ])("applies a full state with a %s version as unversioned", (_name, stateVersion) => {
    const state = applySyncs(sync(5), sync(stateVersion, { hintsUsed: 2 }));

    expect(state.hintsUsed).toBe(2);
    expect(state.lastStateVersion).toBe(5);
  });

  it("applies a lower version after this user's own join", () => {
    const before = applySyncs(sync(9, { hintsUsed: 2 }));

    const rejoined = roomReducer(before, { type: "USER_JOINED", payload: joined("b".repeat(32)) });
    const after = roomReducer(rejoined, { type: "ROOM_SYNC", payload: sync(3, { hintsUsed: 0 }) });

    expect(rejoined.lastStateVersion).toBeNull();
    expect(after.hintsUsed).toBe(0);
  });

  it("keeps the order when the other user joins", () => {
    const before = applySyncs(sync(9, { hintsUsed: 2 }));

    const partner = roomReducer(before, { type: "USER_JOINED", payload: joined("") });
    const after = roomReducer(partner, { type: "ROOM_SYNC", payload: sync(3, { hintsUsed: 0 }) });

    expect(after.hintsUsed).toBe(2);
  });

  it.each([
    ["was created again with the same code", { createdAt: "2026-01-02T00:00:00.000Z" }],
    ["changed", { roomCode: "def-uvw" }],
  ])("applies a lower version when the room %s", (_name, room) => {
    const state = applySyncs(sync(9, { hintsUsed: 2 }), sync(1, { ...room, hintsUsed: 0 }));

    expect(state).toMatchObject({ ...room, hintsUsed: 0, lastStateVersion: 1 });
  });

  it("keeps an ended hint request ended when an older full state arrives late", () => {
    const state = applySyncs(
      sync(5, { pendingHintRequest: PENDING_HINT }),
      sync(6, { pendingHintRequest: null }),
      sync(5, { pendingHintRequest: PENDING_HINT }),
    );

    expect(state.pendingHintRequest).toBeNull();
  });

  it("keeps the newer problem when an older full state arrives late", () => {
    const state = applySyncs(
      sync(7, { problemId: "p1", hintLimit: 2 }),
      sync(8, { problemId: "p2", hintLimit: 3 }),
      sync(7, { problemId: "p1", hintLimit: 2 }),
    );

    expect(state).toMatchObject({ problemId: "p2", hintLimit: 3, lastStateVersion: 8 });
  });
});
