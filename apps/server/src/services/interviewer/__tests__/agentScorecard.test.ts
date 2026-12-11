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

function createHarness(options: { restored?: AgentSnapshot; savesFrom?: Step } = {}) {
  const log: Entry[] = [];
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
  const complete = vi.fn().mockResolvedValue(scorecardResponse);
  const deps: AgentDeps = {
    io,
    logger: createLogger("silent"),
    room,
    rooms: { get: async () => room, update: async (mutate) => mutate(room) },
    durability: {
      persist: async (snapshot) => {
        // From `savesFrom` on, saves fail, like a runner whose save missed its deadline.
        if (snapshot.scorecard.step === options.savesFrom) isSaving = false;
        if (isSaving) log.push({ save: snapshot.scorecard.step });
        return isSaving;
      },
      holdsLease: async () => true,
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
  return { agent, room, log, complete, emitted };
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

    await harness.agent.start();

    expect(scorecardSteps(harness.log)).toEqual([
      { save: "pending" },
      { emit: SocketEvents.INTERVIEWER_ERROR, payload: undefined },
      { save: "none" },
    ]);
    expect(harness.agent.getStatePayload().phase).toBe("coding");
    expect(harness.complete).not.toHaveBeenCalled();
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
  });

  it("reopens a resumed pending scorecard, so a switched problem still gets its greeting", async () => {
    const harness = createHarness({ restored: restoredAt({ step: "pending" }) });
    harness.room.problemId = OTHER_PROBLEM_ID;

    await harness.agent.start();

    expect(harness.emitted(SocketEvents.INTERVIEWER_ERROR)).toHaveLength(1);
    expect(greetingsOf(harness)).toHaveLength(1);
    expect(harness.agent.session.armedProblemId).toBe(OTHER_PROBLEM_ID);
  });
});
