import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Room } from "../Room.js";

const EXECUTION_STALE_MS = 45_000;
const HINT_STREAM_STALE_MS = 30_000;

describe("Room lock flags", () => {
  let room: Room;

  beforeEach(() => {
    vi.useFakeTimers();
    room = new Room("abc-xyz", "collaboration", {
      executionStaleMs: EXECUTION_STALE_MS,
      hintStreamStaleMs: HINT_STREAM_STALE_MS,
    });
    room.problemId = "problem-1";
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("execution", () => {
    it("sets and clears the start time together with the flag", () => {
      room.startExecution();
      expect(room.executionInProgress).toBe(true);
      expect(room.executionStartedAt).toEqual(new Date());

      room.finishExecution();
      expect(room.executionInProgress).toBe(false);
      expect(room.executionStartedAt).toBeNull();
    });

    it("blocks canExecute while the flag is fresh", () => {
      room.startExecution();
      vi.advanceTimersByTime(EXECUTION_STALE_MS);

      expect(room.canExecute()).toEqual({
        allowed: false,
        reason: "Execution already in progress.",
      });
      expect(room.canSwitchProblem().allowed).toBe(false);
      expect(room.isExecutionActive()).toBe(true);
    });

    it("does not block once the flag is older than the limit", () => {
      room.startExecution();
      vi.advanceTimersByTime(EXECUTION_STALE_MS + 1);

      expect(room.canExecute()).toEqual({ allowed: true });
      expect(room.canSwitchProblem()).toEqual({ allowed: true });
      expect(room.isExecutionActive()).toBe(false);
    });

    it("still blocks when the flag has no start time", () => {
      room.executionInProgress = true;
      vi.advanceTimersByTime(EXECUTION_STALE_MS * 10);

      expect(room.canExecute().allowed).toBe(false);
    });

    it("uses 45 seconds as the default limit", () => {
      const defaults = new Room("abc-xyz", "collaboration");
      defaults.problemId = "problem-1";
      defaults.startExecution();

      vi.advanceTimersByTime(45_000);
      expect(defaults.canExecute().allowed).toBe(false);
      vi.advanceTimersByTime(1);
      expect(defaults.canExecute().allowed).toBe(true);
    });
  });

  describe("hint streaming", () => {
    it("sets and clears the start time together with the flag", () => {
      room.startHintStream();
      expect(room.hintStreaming).toBe(true);
      expect(room.hintStreamStartedAt).toEqual(new Date());

      room.finishHintStream();
      expect(room.hintStreaming).toBe(false);
      expect(room.hintStreamStartedAt).toBeNull();
    });

    it("blocks canSwitchProblem while the flag is fresh", () => {
      room.startHintStream();
      vi.advanceTimersByTime(HINT_STREAM_STALE_MS);

      expect(room.canSwitchProblem()).toEqual({
        allowed: false,
        reason: "Cannot switch problems while a hint is being delivered.",
      });
      expect(room.isHintStreamActive()).toBe(true);
    });

    it("does not block once the flag is older than the limit", () => {
      room.startHintStream();
      vi.advanceTimersByTime(HINT_STREAM_STALE_MS + 1);

      expect(room.canSwitchProblem()).toEqual({ allowed: true });
      expect(room.isHintStreamActive()).toBe(false);
    });

    it("uses 30 seconds as the default limit", () => {
      const defaults = new Room("abc-xyz", "collaboration");
      defaults.startHintStream();

      vi.advanceTimersByTime(30_000);
      expect(defaults.isHintStreamActive()).toBe(true);
      vi.advanceTimersByTime(1);
      expect(defaults.isHintStreamActive()).toBe(false);
    });
  });

  it("keeps the public sync payload shape", () => {
    room.startExecution();
    const payload = room.toSyncPayload();

    expect(payload.executionInProgress).toBe(true);
    expect(payload).not.toHaveProperty("executionStartedAt");
    expect(payload).not.toHaveProperty("hintStreamStartedAt");
    expect(payload).not.toHaveProperty("version");
  });
});
