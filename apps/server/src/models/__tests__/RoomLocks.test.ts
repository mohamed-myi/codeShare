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
    it("sets and clears the start time and claim together with the flag", () => {
      const claim = room.startExecution();
      expect(room.executionInProgress).toBe(true);
      expect(room.executionStartedAt).toEqual(new Date());
      expect(room.executionClaim).toBe(claim);

      expect(room.finishExecution(claim)).toBe(true);
      expect(room.executionInProgress).toBe(false);
      expect(room.executionStartedAt).toBeNull();
      expect(room.executionClaim).toBeNull();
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

  describe("execution claims", () => {
    it("reserves a submission when the claim is taken", () => {
      room.startExecution();

      expect(room.submissionsUsed).toBe(1);
    });

    it("refunds the reserved submission when the owner asks for it", () => {
      const claim = room.startExecution();

      expect(room.finishExecution(claim, { refundSubmission: true })).toBe(true);
      expect(room.submissionsUsed).toBe(0);
    });

    it("issues a new claim on a stale takeover and invalidates the old one", () => {
      const first = room.startExecution();
      vi.advanceTimersByTime(EXECUTION_STALE_MS + 1);

      const second = room.startExecution();

      expect(second).not.toBe(first);
      expect(room.renewExecutionClaim(first)).toBe(false);
      expect(room.renewExecutionClaim(second)).toBe(true);
    });

    it("a late finish with an old claim doesn't clear or refund the newer claim", () => {
      const first = room.startExecution();
      vi.advanceTimersByTime(EXECUTION_STALE_MS + 1);
      const second = room.startExecution();

      expect(room.finishExecution(first, { refundSubmission: true })).toBe(false);

      expect(room.executionInProgress).toBe(true);
      expect(room.executionClaim).toBe(second);
      expect(room.isExecutionActive()).toBe(true);
      expect(room.submissionsUsed).toBe(2);
      expect(room.canExecute().allowed).toBe(false);
    });

    it("renewing the claim restarts the stale clock", () => {
      const claim = room.startExecution();
      vi.advanceTimersByTime(EXECUTION_STALE_MS - 1_000);

      expect(room.renewExecutionClaim(claim)).toBe(true);
      vi.advanceTimersByTime(2_000);

      expect(room.isExecutionActive()).toBe(true);
    });

    it("keeps submissions within the limit across stale takeovers", () => {
      const limited = new Room("abc-xyz", "collaboration", {
        submissionLimit: 2,
        executionStaleMs: EXECUTION_STALE_MS,
      });
      limited.problemId = "problem-1";

      const first = limited.startExecution();
      vi.advanceTimersByTime(EXECUTION_STALE_MS + 1);
      expect(limited.canExecute().allowed).toBe(true);
      const second = limited.startExecution();
      vi.advanceTimersByTime(EXECUTION_STALE_MS + 1);

      expect(limited.canExecute()).toEqual({
        allowed: false,
        reason: "Session execution limit reached (2/2).",
      });
      limited.finishExecution(first, { refundSubmission: true });
      limited.finishExecution(second);
      expect(limited.submissionsUsed).toBe(2);
    });
  });

  describe("hint streaming", () => {
    it("sets and clears the start time and claim together with the flag", () => {
      const claim = room.startHintStream();
      expect(room.hintStreaming).toBe(true);
      expect(room.hintStreamStartedAt).toEqual(new Date());
      expect(room.hintStreamClaim).toBe(claim);

      expect(room.finishHintStream(claim)).toBe(true);
      expect(room.hintStreaming).toBe(false);
      expect(room.hintStreamStartedAt).toBeNull();
      expect(room.hintStreamClaim).toBeNull();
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

  describe("hint stream claims", () => {
    it("reserves a hint and an LLM call when the claim is taken", () => {
      room.startHintStream();

      expect(room.hintsUsed).toBe(1);
      expect(room.llmCallsUsed).toBe(1);
    });

    it("refunds the reserved hint and LLM call when the owner asks for it", () => {
      const claim = room.startHintStream();

      expect(room.finishHintStream(claim, { refundUsage: true })).toBe(true);
      expect(room.hintsUsed).toBe(0);
      expect(room.llmCallsUsed).toBe(0);
    });

    it("a late finish with an old claim doesn't clear or refund the newer claim", () => {
      const first = room.startHintStream();
      vi.advanceTimersByTime(HINT_STREAM_STALE_MS + 1);
      const second = room.startHintStream();

      expect(second).not.toBe(first);
      expect(room.finishHintStream(first, { refundUsage: true })).toBe(false);

      expect(room.hintStreamClaim).toBe(second);
      expect(room.isHintStreamActive()).toBe(true);
      expect(room.hintsUsed).toBe(2);
      expect(room.llmCallsUsed).toBe(2);
    });

    it("switching problems drops a stale claim so its late refund can't lower the new count", () => {
      const stale = room.startHintStream();
      vi.advanceTimersByTime(HINT_STREAM_STALE_MS + 1);
      expect(room.canSwitchProblem().allowed).toBe(true);

      room.switchProblem("problem-2", 2);
      room.hintsUsed = 1;

      expect(room.hintStreaming).toBe(false);
      expect(room.finishHintStream(stale, { refundUsage: true })).toBe(false);
      expect(room.hintsUsed).toBe(1);
    });
  });

  it("keeps the public sync payload shape", () => {
    room.startExecution();
    const payload = room.toSyncPayload();

    expect(payload.executionInProgress).toBe(true);
    expect(payload).not.toHaveProperty("executionStartedAt");
    expect(payload).not.toHaveProperty("executionClaim");
    expect(payload).not.toHaveProperty("hintStreamStartedAt");
    expect(payload).not.toHaveProperty("version");
  });
});
