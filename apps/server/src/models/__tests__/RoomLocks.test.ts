import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Room } from "../Room.js";

const EXECUTION_STALE_MS = 45_000;
const HINT_STREAM_STALE_MS = 30_000;
const LLM_CALL_LIMIT = 15;
const PROBLEM_ID = "problem-1";

function storedHint(hintText: string, hintIndex = 0) {
  return { problemId: PROBLEM_ID, hintIndex, hintText };
}

function streamStart(target: Room, claim: string = crypto.randomUUID()) {
  return {
    problemId: PROBLEM_ID,
    hintIndex: target.hintsUsed,
    llmCallLimit: LLM_CALL_LIMIT,
    claim,
  };
}

function claimHintStream(target: Room): string {
  const start = target.startHintStream(streamStart(target));
  if (!start.ok) throw new Error(`hint stream blocked: ${start.reason}`);
  return start.claim;
}

describe("Room lock flags", () => {
  let room: Room;

  beforeEach(() => {
    vi.useFakeTimers();
    room = new Room("abc-xyz", "collaboration", {
      executionStaleMs: EXECUTION_STALE_MS,
      hintStreamStaleMs: HINT_STREAM_STALE_MS,
    });
    room.problemId = PROBLEM_ID;
    room.hintLimit = 3;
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
        isRunActive: true,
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

    it("syncs a fresh flag as running and a stale flag as not running", () => {
      room.startExecution();
      expect(room.toSyncPayload().executionInProgress).toBe(true);

      vi.advanceTimersByTime(EXECUTION_STALE_MS + 1);
      expect(room.toSyncPayload().executionInProgress).toBe(false);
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

    it("refuses to renew a stale claim, so it stays stale", () => {
      const claim = room.startExecution();
      vi.advanceTimersByTime(EXECUTION_STALE_MS + 1);

      expect(room.renewExecutionClaim(claim)).toBe(false);
      expect(room.isExecutionActive()).toBe(false);
    });

    it("treats the finish of a stale claim as lost and refunds nothing", () => {
      const claim = room.startExecution();
      vi.advanceTimersByTime(EXECUTION_STALE_MS + 1);

      expect(room.finishExecution(claim, { refundSubmission: true })).toBe(false);
      expect(room.submissionsUsed).toBe(1);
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

    it("switching problems drops a stale run claim so its late finish changes nothing", () => {
      const stale = room.startExecution();
      vi.advanceTimersByTime(EXECUTION_STALE_MS + 1);
      expect(room.canSwitchProblem().allowed).toBe(true);

      room.switchProblem("problem-2", 2);

      expect(room.executionInProgress).toBe(false);
      expect(room.executionStartedAt).toBeNull();
      expect(room.executionClaim).toBeNull();
      expect(room.finishExecution(stale, { refundSubmission: true })).toBe(false);
      expect(room.submissionsUsed).toBe(1);
    });
  });

  describe("hint streaming", () => {
    it("sets and clears the start time and claim together with the flag", () => {
      const claim = claimHintStream(room);
      expect(room.hintStreaming).toBe(true);
      expect(room.hintStreamStartedAt).toEqual(new Date());
      expect(room.hintStreamClaim).toBe(claim);

      expect(room.finishHintStream(claim)).toBe(true);
      expect(room.hintStreaming).toBe(false);
      expect(room.hintStreamStartedAt).toBeNull();
      expect(room.hintStreamClaim).toBeNull();
    });

    it("blocks canSwitchProblem while the flag is fresh", () => {
      claimHintStream(room);
      vi.advanceTimersByTime(HINT_STREAM_STALE_MS);

      expect(room.canSwitchProblem()).toEqual({
        allowed: false,
        reason: "Cannot switch problems while a hint is being delivered.",
      });
      expect(room.isHintStreamActive()).toBe(true);
    });

    it("does not block once the flag is older than the limit", () => {
      claimHintStream(room);
      vi.advanceTimersByTime(HINT_STREAM_STALE_MS + 1);

      expect(room.canSwitchProblem()).toEqual({ allowed: true });
      expect(room.isHintStreamActive()).toBe(false);
    });

    it("uses 30 seconds as the default limit", () => {
      const defaults = new Room("abc-xyz", "collaboration");
      defaults.problemId = PROBLEM_ID;
      defaults.hintLimit = 1;
      claimHintStream(defaults);

      vi.advanceTimersByTime(30_000);
      expect(defaults.isHintStreamActive()).toBe(true);
      vi.advanceTimersByTime(1);
      expect(defaults.isHintStreamActive()).toBe(false);
    });

    it("sends whether a stream is active in the sync payload, false once it is stale", () => {
      expect(room.toSyncPayload().hintStreamActive).toBe(false);

      claimHintStream(room);
      vi.advanceTimersByTime(HINT_STREAM_STALE_MS);
      expect(room.toSyncPayload().hintStreamActive).toBe(true);

      vi.advanceTimersByTime(1);
      expect(room.hintStreaming).toBe(true);
      expect(room.toSyncPayload().hintStreamActive).toBe(false);
    });

    it("sends false in the sync payload once the stream finishes", () => {
      const claim = claimHintStream(room);
      room.finishHintStream(claim);

      expect(room.toSyncPayload().hintStreamActive).toBe(false);
    });
  });

  describe("hint stream claims", () => {
    it("reserves a hint and an LLM call when the claim is taken", () => {
      claimHintStream(room);

      expect(room.hintsUsed).toBe(1);
      expect(room.llmCallsUsed).toBe(1);
    });

    it("refunds the reserved hint and LLM call when the owner asks for it", () => {
      const claim = claimHintStream(room);

      expect(room.finishHintStream(claim, { refundUsage: true })).toBe(true);
      expect(room.hintsUsed).toBe(0);
      expect(room.llmCallsUsed).toBe(0);
    });

    it("never takes over a fresh claim", () => {
      const first = claimHintStream(room);
      vi.advanceTimersByTime(HINT_STREAM_STALE_MS);

      const second = room.startHintStream(streamStart(room));

      expect(second).toEqual({ ok: false, reason: "hint_streaming_in_progress" });
      expect(room.hintStreamClaim).toBe(first);
      expect(room.hintsUsed).toBe(1);
      expect(room.llmCallsUsed).toBe(1);
    });

    it("rejects a start when no hints are left", () => {
      room.hintsUsed = room.hintLimit;

      const start = room.startHintStream(streamStart(room));

      expect(start).toEqual({ ok: false, reason: "hint_limit_reached" });
      expect(room.hintStreaming).toBe(false);
      expect(room.hintsUsed).toBe(room.hintLimit);
    });

    it("rejects a start when the LLM call cap is reached", () => {
      room.llmCallsUsed = LLM_CALL_LIMIT;

      const start = room.startHintStream(streamStart(room));

      expect(start).toEqual({ ok: false, reason: "room_llm_limit_reached" });
      expect(room.hintStreaming).toBe(false);
      expect(room.llmCallsUsed).toBe(LLM_CALL_LIMIT);
    });

    it("rejects a start for a problem the room no longer has", () => {
      room.switchProblem("problem-2", 2);

      const start = room.startHintStream(streamStart(room));

      expect(start).toEqual({ ok: false, reason: "problem_changed" });
      expect(room.hintStreaming).toBe(false);
      expect(room.hintsUsed).toBe(0);
      expect(room.llmCallsUsed).toBe(0);
    });

    it("keeps the claim it is given", () => {
      const start = room.startHintStream(streamStart(room, "claim-1"));

      expect(start).toEqual({ ok: true, claim: "claim-1" });
      expect(room.hintStreamClaim).toBe("claim-1");
    });

    it("rejects a start at a hint index that was already delivered", () => {
      const stale = streamStart(room);
      const first = claimHintStream(room);
      room.finishHintStream(first, { deliveredHint: "first" });

      expect(room.startHintStream(stale)).toEqual({ ok: false, reason: "hint_already_delivered" });
      expect(room.hintStreaming).toBe(false);
      expect(room.hintsUsed).toBe(1);
      expect(room.llmCallsUsed).toBe(1);
    });

    it("reports the hint and LLM limits before an index mismatch", () => {
      const stale = streamStart(room);
      room.hintsUsed = 1;
      room.llmCallsUsed = LLM_CALL_LIMIT;
      expect(room.startHintStream(stale)).toEqual({ ok: false, reason: "room_llm_limit_reached" });

      room.hintsUsed = room.hintLimit;
      expect(room.startHintStream(stale)).toEqual({ ok: false, reason: "hint_limit_reached" });
    });

    it("records the delivered hint only for the claim owner", () => {
      const first = claimHintStream(room);
      vi.advanceTimersByTime(HINT_STREAM_STALE_MS + 1);
      const second = claimHintStream(room);

      expect(room.finishHintStream(first, { deliveredHint: "late" })).toBe(false);
      expect(room.hintHistory).toEqual([]);
      expect(room.finishHintStream(second, { deliveredHint: "fresh" })).toBe(true);
      expect(room.hintHistory).toEqual(["fresh"]);
      expect(room.hintsUsed).toBe(2);
    });

    it("a late finish with an old claim doesn't clear or refund the newer claim", () => {
      const first = claimHintStream(room);
      vi.advanceTimersByTime(HINT_STREAM_STALE_MS + 1);
      const second = claimHintStream(room);

      expect(second).not.toBe(first);
      expect(room.finishHintStream(first, { refundUsage: true })).toBe(false);

      expect(room.hintStreamClaim).toBe(second);
      expect(room.isHintStreamActive()).toBe(true);
      expect(room.hintsUsed).toBe(2);
      expect(room.llmCallsUsed).toBe(2);
    });

    it("switching problems drops a stale claim so its late refund can't lower the new count", () => {
      const stale = claimHintStream(room);
      vi.advanceTimersByTime(HINT_STREAM_STALE_MS + 1);
      expect(room.canSwitchProblem().allowed).toBe(true);

      room.switchProblem("problem-2", 2);
      room.hintsUsed = 1;

      expect(room.hintStreaming).toBe(false);
      expect(room.finishHintStream(stale, { refundUsage: true })).toBe(false);
      expect(room.hintsUsed).toBe(1);
    });
  });

  describe("stored hints", () => {
    it("records the hint and counts it", () => {
      expect(room.recordStoredHint(storedHint("Try a hash map."))).toEqual({ ok: true });

      expect(room.hintsUsed).toBe(1);
      expect(room.hintHistory).toEqual(["Try a hash map."]);
    });

    it("rejects a hint when no hints are left", () => {
      room.hintsUsed = room.hintLimit;

      expect(room.recordStoredHint(storedHint("extra"))).toEqual({
        ok: false,
        reason: "hint_limit_reached",
      });
      expect(room.hintsUsed).toBe(room.hintLimit);
      expect(room.hintHistory).toEqual([]);
    });

    it("rejects a hint while a fresh stream is active", () => {
      claimHintStream(room);

      expect(room.recordStoredHint(storedHint("extra"))).toEqual({
        ok: false,
        reason: "hint_streaming_in_progress",
      });
      expect(room.hintsUsed).toBe(1);
    });

    it("rejects a hint for a problem the room no longer has", () => {
      room.switchProblem("problem-2", 2);

      expect(room.recordStoredHint(storedHint("old"))).toEqual({
        ok: false,
        reason: "problem_changed",
      });
      expect(room.hintsUsed).toBe(0);
      expect(room.hintHistory).toEqual([]);
    });

    it("rejects a hint looked up at an index that was already delivered", () => {
      expect(room.recordStoredHint(storedHint("first", 0))).toEqual({ ok: true });

      expect(room.recordStoredHint(storedHint("first", 0))).toEqual({
        ok: false,
        reason: "hint_already_delivered",
      });
      expect(room.recordStoredHint(storedHint("second", 1))).toEqual({ ok: true });
      expect(room.hintHistory).toEqual(["first", "second"]);
    });

    it("reports the hint limit before an index mismatch", () => {
      room.hintLimit = 1;
      room.recordStoredHint(storedHint("first", 0));

      expect(room.recordStoredHint(storedHint("first", 0))).toEqual({
        ok: false,
        reason: "hint_limit_reached",
      });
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
