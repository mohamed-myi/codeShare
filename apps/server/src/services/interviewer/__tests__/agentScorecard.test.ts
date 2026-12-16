import { SocketEvents } from "@codeshare/shared";
import type { Server } from "socket.io";
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { createDeferredCompletion } from "../../../__tests__/helpers/deferredCompletion.js";
import { createLogger } from "../../../lib/logger.js";
import { Room } from "../../../models/Room.js";
import type { AgentDeps } from "../agentDeps.js";
import { armedSession } from "../agentSession.js";
import { InterviewerAgent } from "../InterviewerAgent.js";
import type { AgentSnapshot, ScorecardStep } from "../interviewerState.js";
import {
  generatedScorecard,
  OTHER_PROBLEM_ID,
  PROBLEM_ID,
  problem,
  scorecardResponse,
  storedState,
} from "./interviewerFixtures.js";

type Step = ScorecardStep["step"];

/** Saves and emits in the order they happened. */
type Entry = { save: Step } | { emit: string; payload: unknown } | { ended: string };

interface HarnessOptions {
  restored?: AgentSnapshot;
  savesFrom?: Step;
  // The first room write lands at once; its reply waits for this.
  holdFirstUpdate?: Promise<void>;
  holdsLease?: () => Promise<boolean>;
}

function createHarness(options: HarnessOptions = {}) {
  const log: Entry[] = [];
  const saved: AgentSnapshot[] = [];
  const io = {
    to: () => ({
      emit: (event: string, payload: unknown) => {
        log.push({ emit: event, payload });
        return true;
      },
    }),
  } as unknown as Server;
  const room = new Room("abc-def", "collaboration");
  room.interviewerEnabled = true;
  room.problemId = PROBLEM_ID;
  let isSaving = true;
  let heldUpdate = options.holdFirstUpdate;
  const complete = vi.fn().mockResolvedValue(scorecardResponse);
  const deps: AgentDeps = {
    io,
    logger: createLogger("silent"),
    room,
    rooms: {
      get: async () => room,
      update: async (mutate) => {
        const result = mutate(room);
        const held = heldUpdate;
        heldUpdate = undefined;
        await held;
        return result;
      },
    },
    durability: {
      persist: async (snapshot) => {
        // From `savesFrom` on, saves fail, like a runner whose save missed its deadline.
        if (snapshot.scorecard.step === options.savesFrom) isSaving = false;
        if (isSaving) {
          log.push({ save: snapshot.scorecard.step });
          saved.push(structuredClone(snapshot));
        }
        return isSaving;
      },
      holdsLease: options.holdsLease ?? (async () => true),
      endSession: async (problemId) => {
        log.push({ ended: problemId });
      },
    },
    retainDoc: async () => ({ doc: new Y.Doc(), release: () => undefined }),
    findProblem: vi.fn().mockResolvedValue(problem),
    complete,
    reserveLLMCall: vi.fn().mockResolvedValue(true),
    evaluationIntervalMs: 60_000,
    now: () => 1_000_000,
    restored: options.restored,
  };
  const agent = new InterviewerAgent(deps);
  const emitted = (event: string) =>
    log.flatMap((entry) => ("emit" in entry && entry.emit === event ? [entry.payload] : []));
  return { agent, deps, room, log, saved, complete, emitted };
}

function gate(): { opened: Promise<void>; open: () => void } {
  let open = (): void => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

/** The flag an old runner's reserve left in the room. */
function leaveFlag(room: Room): void {
  room.interviewerPendingScorecard = {
    id: "old-attempt",
    trigger: "session_end",
    startedAt: Date.now(),
  };
}

/** The log without emits other than the scorecard's and the error's. */
function scorecardSteps(log: Entry[]): Entry[] {
  const kept: string[] = [SocketEvents.SCORECARD_READY, SocketEvents.INTERVIEWER_ERROR];
  return log
    .filter((entry) => !("emit" in entry) || kept.includes(entry.emit))
    .map((entry) => ("emit" in entry ? { emit: entry.emit, payload: undefined } : entry));
}

function restoredAt(scorecard: ScorecardStep): AgentSnapshot {
  const { sessionId: _sessionId, ...snapshot } = storedState({ phase: "wrapped", scorecard });
  return snapshot;
}

describe("scorecard delivery", () => {
  it("saves the scorecard before it sends it and ends the session once it was sent", async () => {
    const harness = createHarness();
    await harness.agent.start();

    await harness.agent.endInterview();

    const steps = scorecardSteps(harness.log);
    const generatedAt = steps.findIndex((entry) => "save" in entry && entry.save === "generated");
    expect(steps.slice(generatedAt)).toEqual([
      { save: "generated" },
      { emit: SocketEvents.SCORECARD_READY, payload: undefined },
      { save: "announced" },
      { ended: PROBLEM_ID },
    ]);
  });

  it("keeps the scorecard as the room's last one, saved with it before the room sees it (AC-M5f)", async () => {
    const harness = createHarness();
    await harness.agent.start();

    await harness.agent.endInterview();

    const [sent] = harness.emitted(SocketEvents.SCORECARD_READY);
    const generated = harness.saved.find((snapshot) => snapshot.scorecard.step === "generated");
    const announced = harness.saved.find((snapshot) => snapshot.scorecard.step === "announced");
    expect(sent).toBeDefined();
    expect(generated?.lastScorecard).toEqual(sent);
    expect(announced?.lastScorecard).toEqual(sent);
  });

  it("sends nothing and keeps the session when the scorecard's save fails", async () => {
    const harness = createHarness({ savesFrom: "generated" });
    await harness.agent.start();

    await harness.agent.endInterview();

    expect(harness.emitted(SocketEvents.SCORECARD_READY)).toEqual([]);
    expect(harness.log.some((entry) => "ended" in entry)).toBe(false);
  });

  it("sends a stored scorecard that wasn't announced, then ends the session", async () => {
    const stored = generatedScorecard();
    const harness = createHarness({ restored: restoredAt(stored) });

    await harness.agent.start();

    expect(harness.emitted(SocketEvents.SCORECARD_READY)).toEqual([stored.scorecard]);
    expect(scorecardSteps(harness.log)).toEqual([
      { save: "generated" },
      { emit: SocketEvents.SCORECARD_READY, payload: undefined },
      { save: "announced" },
      { ended: PROBLEM_ID },
    ]);
    expect(harness.complete).not.toHaveBeenCalled();
  });

  it("ends a session whose scorecard was announced without sending it again", async () => {
    const harness = createHarness({ restored: restoredAt({ step: "announced" }) });

    await harness.agent.start();

    expect(scorecardSteps(harness.log)).toEqual([{ ended: PROBLEM_ID }]);
  });

  it("tells the room a scorecard it resumes in flight failed, and reopens the session", async () => {
    const harness = createHarness({ restored: restoredAt({ step: "pending" }) });
    leaveFlag(harness.room);

    await harness.agent.start();

    expect(scorecardSteps(harness.log)).toEqual([
      { save: "pending" },
      { emit: SocketEvents.INTERVIEWER_ERROR, payload: undefined },
      { save: "none" },
    ]);
    expect(harness.agent.getStatePayload().phase).toBe("coding");
    expect(harness.complete).not.toHaveBeenCalled();
    expect(harness.room.interviewerPendingScorecard).toBeNull();
  });

  it("reopens a resumed scorecard without a 2nd error when the old runner cleared the flag", async () => {
    const harness = createHarness({ restored: restoredAt({ step: "pending" }) });

    await harness.agent.start();

    expect(harness.emitted(SocketEvents.INTERVIEWER_ERROR)).toEqual([]);
    expect(harness.agent.getStatePayload().phase).toBe("coding");
  });

  it("keeps the scorecard pending in storage until the room heard it failed", async () => {
    const harness = createHarness();
    harness.complete.mockRejectedValue(new Error("model down"));
    await harness.agent.start();

    await harness.agent.endInterview();

    const steps = scorecardSteps(harness.log);
    const failedAt = steps.findIndex(
      (entry) => "emit" in entry && entry.emit === SocketEvents.INTERVIEWER_ERROR,
    );
    expect(steps.slice(failedAt - 1)).toEqual([
      { save: "pending" },
      { emit: SocketEvents.INTERVIEWER_ERROR, payload: undefined },
      { save: "none" },
    ]);
  });
});

describe("problem switches during a scorecard", () => {
  function greetingsOf(harness: ReturnType<typeof createHarness>): unknown[] {
    return harness
      .emitted(SocketEvents.INTERVIEWER_MESSAGE)
      .filter((message) => (message as { trigger?: string }).trigger === "session_start");
  }

  async function endWithPendingScorecard() {
    const llm = createDeferredCompletion();
    const harness = createHarness();
    harness.complete.mockImplementation(llm.complete);
    await harness.agent.start();
    const ending = harness.agent.endInterview();
    await vi.waitFor(() => expect(llm.complete).toHaveBeenCalledTimes(1));
    return { harness, ending, resolve: () => llm.resolveAll(scorecardResponse) };
  }

  it("ignores a switch until the scorecard ends the session", async () => {
    const { harness, ending, resolve } = await endWithPendingScorecard();

    harness.room.problemId = OTHER_PROBLEM_ID;
    await harness.agent.tick();
    resolve();
    await ending;

    expect(greetingsOf(harness)).toHaveLength(1);
    expect(harness.emitted(SocketEvents.SCORECARD_READY)).toHaveLength(1);
    expect(harness.log.filter((entry) => "ended" in entry)).toEqual([{ ended: PROBLEM_ID }]);
    expect(harness.agent.session.armedProblemId).toBe(PROBLEM_ID);
  });

  it("writes nothing onto a session that replaced the one it started with", async () => {
    const { harness, ending, resolve } = await endWithPendingScorecard();

    const next = armedSession(harness.agent.session, OTHER_PROBLEM_ID, 1_000_000);
    harness.agent.session = next;
    resolve();
    await ending;

    expect(harness.emitted(SocketEvents.SCORECARD_READY)).toEqual([]);
    expect(harness.log.some((entry) => "ended" in entry)).toBe(false);
    expect(next.scorecard).toEqual({ step: "none" });
    expect(harness.emitted(SocketEvents.INTERVIEWER_ERROR)).toHaveLength(1);
    expect(harness.room.interviewerPendingScorecard).toBeNull();
  });

  it("ignores a switch that a tick reads while the scorecard is reserved", async () => {
    const reply = gate();
    const harness = createHarness({ holdFirstUpdate: reply.opened });
    await harness.agent.start();
    const ending = harness.agent.endInterview();
    await vi.waitFor(() => expect(harness.room.pendingScorecard()).not.toBeNull());

    harness.room.problemId = OTHER_PROBLEM_ID;
    await harness.agent.tick();
    reply.open();
    await ending;

    expect(greetingsOf(harness)).toHaveLength(1);
    expect(harness.emitted(SocketEvents.SCORECARD_READY)).toHaveLength(1);
    expect(harness.log.filter((entry) => "ended" in entry)).toEqual([{ ended: PROBLEM_ID }]);
  });

  it("reopens a resumed pending scorecard, so a switched problem still gets its greeting", async () => {
    const harness = createHarness({ restored: restoredAt({ step: "pending" }) });
    leaveFlag(harness.room);
    harness.room.problemId = OTHER_PROBLEM_ID;

    await harness.agent.start();

    expect(harness.emitted(SocketEvents.INTERVIEWER_ERROR)).toHaveLength(1);
    expect(greetingsOf(harness)).toHaveLength(1);
    expect(harness.agent.session.armedProblemId).toBe(OTHER_PROBLEM_ID);
  });
});

describe("a pending flag left by a reserve", () => {
  it("clears the flag and tells the room when the pending step can't be saved", async () => {
    const harness = createHarness({ savesFrom: "pending" });
    await harness.agent.start();

    await harness.agent.endInterview();

    expect(harness.emitted(SocketEvents.INTERVIEWER_ERROR)).toHaveLength(1);
    expect(harness.emitted(SocketEvents.SCORECARD_PENDING)).toEqual([]);
    expect(harness.room.interviewerPendingScorecard).toBeNull();
    expect(harness.complete).not.toHaveBeenCalled();
  });

  it.each([
    ["the takeover", false],
    ["the old runner", true],
  ])("sends 1 error when %s clears a flag left by a stopped reserve", async (_who, isOldFirst) => {
    const reply = gate();
    const old = createHarness({ holdFirstUpdate: reply.opened });
    await old.agent.start();
    const ending = old.agent.endInterview();
    await vi.waitFor(() => expect(old.room.pendingScorecard()).not.toBeNull());
    old.agent.destroy();
    const next = new InterviewerAgent({ ...old.deps, restored: old.agent.snapshot() });

    if (isOldFirst) {
      reply.open();
      await ending;
    }
    await next.start();
    reply.open();
    await ending;

    expect(old.emitted(SocketEvents.INTERVIEWER_ERROR)).toHaveLength(1);
    expect(old.room.interviewerPendingScorecard).toBeNull();
    expect(next.getStatePayload().phase).not.toBe("wrapped");
    next.destroy();
  });

  it("leaves the flag to the runner that took over when a late failure finds no lease", async () => {
    const llm = createDeferredCompletion();
    let hasLease = true;
    const harness = createHarness({ holdsLease: async () => hasLease });
    harness.complete.mockImplementation(llm.complete);
    await harness.agent.start();
    const ending = harness.agent.endInterview();
    await vi.waitFor(() => expect(llm.complete).toHaveBeenCalledTimes(1));
    const newer = { id: "newer-attempt", trigger: "session_end", startedAt: Date.now() } as const;
    harness.room.interviewerPendingScorecard = { ...newer };
    hasLease = false;

    llm.resolveAll("not a scorecard");
    await ending;

    expect(harness.room.interviewerPendingScorecard).toEqual(newer);
    expect(harness.emitted(SocketEvents.INTERVIEWER_ERROR)).toEqual([]);
  });
});
