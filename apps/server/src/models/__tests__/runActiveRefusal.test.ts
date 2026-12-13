import { ExecutionErrorType } from "@codeshare/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claimExecution, finishClaim } from "../executionClaims.js";
import { Room } from "../Room.js";

// AC-L43a at the model: the refusal of a second run names the starter and is marked as "run
// active", so the handler can send it unversioned with isRunStillActive. AC-M1a at the model: the
// finish gives the room's run back only when the run isn't counted.

const STALE_MS = 45_000;

function newRoom(): Room {
  const room = new Room("abc-xyz", "collaboration", { executionStaleMs: STALE_MS });
  room.problemId = "problem-1";
  room.addUser("Alex", "peer", "socket-alex");
  room.addUser("Blair", "peer", "socket-blair");
  return room;
}

describe("a refused second run in the room model", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("names a starter who pressed Run", () => {
    const room = newRoom();
    room.startExecution({ displayName: "Alex", executionType: "run" });

    expect(room.canExecute()).toEqual({
      allowed: false,
      reason: "Alex is already running the code.",
      isRunActive: true,
    });
  });

  it("names a starter who pressed Submit", () => {
    const room = newRoom();
    room.startExecution({ displayName: "Alex", executionType: "submit" });

    expect(room.canExecute().reason).toBe("Alex is already submitting the code.");
  });

  it("drops the name once the run went stale", () => {
    const room = newRoom();
    room.startExecution({ displayName: "Alex", executionType: "run" });
    vi.advanceTimersByTime(STALE_MS + 1);

    expect(room.canExecute()).toEqual({ allowed: true });
  });

  it("doesn't mark a room limit refusal as run active", () => {
    const room = newRoom();
    room.submissionLimit = 1;
    room.submissionsUsed = 1;

    const attempt = claimExecution(room, { socketId: "socket-blair", executionType: "run" });

    expect(attempt).toEqual({
      ok: false,
      reason: "Session execution limit reached (1/1).",
      errorType: ExecutionErrorType.ROOM_LIMIT,
    });
  });

  it("passes the run active mark and the starter's name through the claim", () => {
    const room = newRoom();
    const first = claimExecution(room, { socketId: "socket-alex", executionType: "submit" });
    expect(first.ok).toBe(true);

    const second = claimExecution(room, { socketId: "socket-blair", executionType: "run" });

    expect(second).toEqual({
      ok: false,
      reason: "Alex is already submitting the code.",
      errorType: ExecutionErrorType.ROOM_LIMIT,
      isRunActive: true,
    });
    expect(room.submissionsUsed).toBe(1);
  });
});

describe("the room run at the finish", () => {
  it("gives the run back when the finish isn't told to keep it", () => {
    const room = newRoom();
    const claimed = claimExecution(room, { socketId: "socket-alex", executionType: "run" });
    if (!claimed.ok) throw new Error(claimed.reason);
    expect(room.submissionsUsed).toBe(1);

    finishClaim(room, {
      claim: claimed.claim,
      problemId: claimed.problemId,
      submissionReserved: false,
    });

    expect(room.submissionsUsed).toBe(0);
  });

  it("keeps the run counted for a run that lost its claim to a newer run", () => {
    const room = newRoom();
    const lost = claimExecution(room, { socketId: "socket-alex", executionType: "run" });
    if (!lost.ok) throw new Error(lost.reason);
    room.finishExecution(lost.claim, { refundSubmission: false });
    const newer = claimExecution(room, { socketId: "socket-blair", executionType: "run" });
    if (!newer.ok) throw new Error(newer.reason);

    const check = finishClaim(room, {
      claim: lost.claim,
      problemId: lost.problemId,
      submissionReserved: false,
    });

    expect(check.isOwner).toBe(false);
    expect(room.submissionsUsed).toBe(2);
  });
});
