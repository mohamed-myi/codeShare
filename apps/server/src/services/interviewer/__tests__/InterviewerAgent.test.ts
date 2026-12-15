import type { Problem, SubmitResult } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import type { Server } from "socket.io";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { createDeferredCompletion } from "../../../__tests__/helpers/deferredCompletion.js";
import { createLogger } from "../../../lib/logger.js";
import { metricsRegistry } from "../../../lib/metrics/registry.js";
import { Room } from "../../../models/Room.js";
import { type DocLease, DocUnavailableError } from "../../../ws/roomDocs.js";
import { InterviewerAgent, type InterviewerAgentDeps } from "../InterviewerAgent.js";

const problem: Problem = {
  id: "00000000-0000-4000-8000-000000000001",
  slug: "two-sum",
  title: "Two Sum",
  difficulty: "easy",
  category: "arrays",
  description: "Find two numbers that add to target.",
  constraints: ["2 <= nums.length"],
  solution: null,
  timeLimitMs: 5000,
  source: "curated",
  sourceUrl: null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

const askResponse = JSON.stringify({
  action: "ask",
  message: "What is the complexity of that loop?",
  lineRef: 2,
});

const noneResponse = JSON.stringify({ action: "none", message: "", lineRef: null });

const scorecardResponse = JSON.stringify({
  complexity: { score: 3, evidence: [] },
  codeQuality: { score: 3, evidence: [] },
  edgeCases: { score: 3, evidence: [] },
  communication: { score: 3, evidence: [] },
  summary: "Solid.",
  strengths: [],
  improvements: [],
});

interface EmittedEvent {
  event: string;
  payload: unknown;
}

function createHarness(overrides?: Partial<InterviewerAgentDeps>) {
  const emitted: EmittedEvent[] = [];
  const io = {
    to: () => ({
      emit: (event: string, payload: unknown) => {
        emitted.push({ event, payload });
      },
    }),
  } as unknown as Server;

  const room = new Room("abc-def", "collaboration");
  room.interviewerEnabled = true;
  room.problemId = problem.id;

  const doc = new Y.Doc();
  let nowMs = 1_000_000;

  const deps: InterviewerAgentDeps = {
    io,
    logger: createLogger("silent"),
    room,
    rooms: { get: async () => room, update: async (mutate) => mutate(room) },
    durability: {
      persist: async () => true,
      holdsLease: async () => true,
      endSession: async () => undefined,
    },
    retainDoc: async () => ({ doc, release: () => undefined }),
    findProblem: vi.fn().mockResolvedValue(problem),
    complete: vi.fn().mockResolvedValue(askResponse),
    reserveLLMCall: vi.fn().mockResolvedValue(true),
    now: () => nowMs,
    ...overrides,
  };

  const agent = new InterviewerAgent(deps);
  return {
    agent,
    deps,
    room,
    doc,
    emitted,
    advance: (ms: number) => {
      nowMs += ms;
    },
    messagesOf: (event: string) => emitted.filter((entry) => entry.event === event),
  };
}

beforeEach(() => {
  metricsRegistry.reset();
});

describe("session arming", () => {
  it("sends a deterministic intro asking for the approach, without an LLM call", async () => {
    const harness = createHarness();
    await harness.agent.tick();

    const messages = harness.messagesOf(SocketEvents.INTERVIEWER_MESSAGE);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.payload).toMatchObject({
      role: "interviewer",
      trigger: "session_start",
    });
    expect(harness.deps.complete).not.toHaveBeenCalled();
    expect(harness.agent.getStatePayload().phase).toBe("awaiting_approach");
  });

  it("does nothing when no problem is selected", async () => {
    const harness = createHarness();
    harness.room.problemId = null;
    await harness.agent.tick();

    expect(harness.messagesOf(SocketEvents.INTERVIEWER_MESSAGE)).toHaveLength(0);
  });
});

describe("approach conversation", () => {
  it("moves to coding and replies when the candidate explains their approach", async () => {
    const harness = createHarness();
    await harness.agent.tick();

    await harness.agent.handleUserMessage("I'll use a hash map for O(1) lookups.", "Cam");

    expect(harness.agent.getStatePayload().phase).toBe("coding");
    const messages = harness.messagesOf(SocketEvents.INTERVIEWER_MESSAGE);
    // intro + echoed user message + LLM reply
    expect(messages).toHaveLength(3);
    expect(messages[1]?.payload).toMatchObject({ role: "user" });
    expect(messages[2]?.payload).toMatchObject({
      role: "interviewer",
      text: "What is the complexity of that loop?",
      lineRef: 2,
    });
  });
});

describe("timed triggers", () => {
  it("nudges after a long idle stall", async () => {
    const harness = createHarness();
    await harness.agent.tick();
    await harness.agent.handleUserMessage("Hash map.", "Cam"); // consumes 1 intervention

    harness.advance(120_000); // past cooldown and idle threshold
    await harness.agent.tick();

    expect(harness.deps.complete).toHaveBeenCalledTimes(2);
  });

  it("respects the cooldown between interventions", async () => {
    const harness = createHarness();
    await harness.agent.tick();
    await harness.agent.handleUserMessage("Hash map.", "Cam");

    harness.advance(5_000); // within cooldown
    await harness.agent.tick();

    expect(harness.deps.complete).toHaveBeenCalledTimes(1);
  });

  it("stays silent when the model chooses action none, but consumes budget", async () => {
    const harness = createHarness({ complete: vi.fn().mockResolvedValue(noneResponse) });
    await harness.agent.tick();
    const before = harness.messagesOf(SocketEvents.INTERVIEWER_MESSAGE).length;

    harness.advance(120_000);
    await harness.agent.tick();

    expect(harness.messagesOf(SocketEvents.INTERVIEWER_MESSAGE)).toHaveLength(before);
    expect(harness.agent.getStatePayload().interventionsUsed).toBe(1);
  });

  it("stays silent when the daily LLM quota is exhausted", async () => {
    const harness = createHarness({ reserveLLMCall: vi.fn().mockResolvedValue(false) });
    await harness.agent.tick();

    harness.advance(120_000);
    await harness.agent.tick();

    expect(harness.deps.complete).not.toHaveBeenCalled();
  });

  it("survives LLM failures silently", async () => {
    const harness = createHarness({ complete: vi.fn().mockRejectedValue(new Error("boom")) });
    await harness.agent.tick();

    harness.advance(120_000);
    await expect(harness.agent.tick()).resolves.toBeUndefined();
  });
});

describe("review regressions", () => {
  it("nags about premature coding at most once, then treats the candidate as coding", async () => {
    const harness = createHarness();
    await harness.agent.tick();

    harness.doc.getText("monaco").insert(0, "def twoSum(nums, target):\n    seen = {}\n");
    harness.advance(120_000);
    await harness.agent.tick();
    expect(harness.deps.complete).toHaveBeenCalledTimes(1);
    expect(harness.agent.getStatePayload().phase).toBe("coding");

    // More typing plus another cooldown window must not re-trigger the nag.
    harness.doc.getText("monaco").insert(0, "# more\n");
    harness.advance(120_000);
    await harness.agent.tick();
    const secondCall = (harness.deps.complete as ReturnType<typeof vi.fn>).mock.calls[1];
    if (secondCall) {
      expect(secondCall[0][1].content).not.toContain("without explaining their approach");
    }
  });

  it("drops an intervention that resolves after the session wrapped", async () => {
    let resolveCompletion: (value: string) => void = () => {};
    const scorecardOrSlowAsk = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            resolveCompletion = resolve;
          }),
      )
      .mockResolvedValueOnce(scorecardResponse);
    const harness = createHarness({ complete: scorecardOrSlowAsk });
    await harness.agent.tick();

    // Start a slow intervention (idle stall), then wrap the session before it resolves.
    harness.advance(120_000);
    const pendingIntervention = harness.agent.tick();

    const submit: SubmitResult = { type: "submit", passed: 10, total: 10, firstFailure: null };
    harness.agent.handleExecutionResult(submit);
    await vi.waitFor(() => {
      expect(harness.messagesOf(SocketEvents.SCORECARD_READY)).toHaveLength(1);
    });

    resolveCompletion(askResponse);
    await pendingIntervention;

    const lateChat = harness
      .messagesOf(SocketEvents.INTERVIEWER_MESSAGE)
      .filter(
        (entry) =>
          (entry.payload as { text?: string }).text === "What is the complexity of that loop?",
      );
    expect(lateChat).toHaveLength(0);
  });

  it("abandons an arm when the problem switches during the fetch", async () => {
    let resolveProblem: (value: typeof problem) => void = () => {};
    const findProblem = vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveProblem = resolve;
        }),
    );
    const harness = createHarness({ findProblem });

    const arming = harness.agent.tick();
    harness.room.problemId = "00000000-0000-4000-8000-000000000099"; // switched mid-fetch
    resolveProblem(problem);
    await arming;

    expect(harness.messagesOf(SocketEvents.INTERVIEWER_MESSAGE)).toHaveLength(0);
  });
});

describe("room-level budget", () => {
  const otherProblemId = "00000000-0000-4000-8000-000000000002";
  const earlyCode = "def twoSum(nums, target):\n    seen = {}\n";

  it("keeps the used count and cooldown when a new agent starts on the same room", async () => {
    const harness = createHarness();
    await harness.agent.tick();
    await harness.agent.handleUserMessage("Hash map.", "Cam");
    harness.agent.destroy();

    const next = new InterviewerAgent(harness.deps);
    await next.tick();
    expect(next.getStatePayload().interventionsUsed).toBe(1);

    // Premature coding would fire here if the cooldown had been reset.
    harness.doc.getText("monaco").insert(0, earlyCode);
    harness.advance(5_000);
    await next.tick();
    expect(harness.deps.complete).toHaveBeenCalledTimes(1);

    harness.advance(60_000);
    await next.tick();
    expect(harness.deps.complete).toHaveBeenCalledTimes(2);
    expect(harness.room.interviewerInterventionsUsed).toBe(2);
  });

  it("keeps the used count and cooldown across a problem switch", async () => {
    const harness = createHarness();
    await harness.agent.tick();
    await harness.agent.handleUserMessage("Hash map.", "Cam");

    harness.room.problemId = otherProblemId;
    await harness.agent.tick();
    expect(harness.agent.getStatePayload().interventionsUsed).toBe(1);

    harness.doc.getText("monaco").insert(0, earlyCode);
    harness.advance(5_000);
    await harness.agent.tick();
    expect(harness.deps.complete).toHaveBeenCalledTimes(1);

    harness.advance(60_000);
    await harness.agent.tick();
    expect(harness.deps.complete).toHaveBeenCalledTimes(2);
  });

  it("stops interventions at the cap even after a new agent starts", async () => {
    const harness = createHarness({ triggerConfig: { maxInterventions: 1 } });
    await harness.agent.tick();
    await harness.agent.handleUserMessage("Hash map.", "Cam");
    harness.agent.destroy();

    const next = new InterviewerAgent(harness.deps);
    await next.tick();
    await next.handleUserMessage("Still a hash map.", "Cam");

    expect(harness.deps.complete).toHaveBeenCalledTimes(1);
    expect(harness.room.interviewerInterventionsUsed).toBe(1);
  });
});

describe("scorecard cap", () => {
  const problemIds = [problem.id, "00000000-0000-4000-8000-000000000002"];

  // A scorecard ends the session, so the next problem gets a new agent, like a new runner.
  async function switchProblem(
    agent: InterviewerAgent,
    harness: ReturnType<typeof createHarness>,
  ): Promise<InterviewerAgent> {
    agent.destroy();
    harness.room.problemId = problemIds.find((id) => id !== harness.room.problemId) ?? null;
    const next = new InterviewerAgent(harness.deps);
    await next.tick();
    return next;
  }

  it("allows 3 scorecards per room by default, across problem switches and new agents", async () => {
    const complete = vi.fn().mockResolvedValue(scorecardResponse);
    const harness = createHarness({ complete });
    await harness.agent.tick();
    await harness.agent.endInterview();
    const second = await switchProblem(harness.agent, harness);
    await second.endInterview();
    second.destroy();

    const third = new InterviewerAgent(harness.deps);
    await third.tick();
    await third.endInterview();
    const fourth = await switchProblem(third, harness);
    await fourth.endInterview();

    expect(complete).toHaveBeenCalledTimes(3);
    expect(harness.messagesOf(SocketEvents.SCORECARD_READY)).toHaveLength(3);
    expect(harness.messagesOf(SocketEvents.SCORECARD_PENDING)).toHaveLength(3);
    expect(harness.room.interviewerScorecardsUsed).toBe(3);
    expect(harness.messagesOf(SocketEvents.INTERVIEWER_ERROR).at(-1)?.payload).toMatchObject({
      message: expect.stringContaining("limit"),
    });
    expect(fourth.getStatePayload().phase).not.toBe("wrapped");
  });

  it("rejects a solved scorecard past the cap without leaving the room pending", async () => {
    const complete = vi.fn().mockResolvedValue(scorecardResponse);
    const harness = createHarness({ complete, maxScorecards: 1 });
    await harness.agent.tick();
    await harness.agent.endInterview();
    const next = await switchProblem(harness.agent, harness);

    const submit: SubmitResult = { type: "submit", passed: 10, total: 10, firstFailure: null };
    next.handleExecutionResult(submit);
    await vi.waitFor(() => {
      expect(harness.messagesOf(SocketEvents.INTERVIEWER_ERROR)).toHaveLength(1);
    });

    expect(complete).toHaveBeenCalledTimes(1);
    expect(harness.messagesOf(SocketEvents.SCORECARD_PENDING)).toHaveLength(1);
    expect(next.getStatePayload().phase).not.toBe("wrapped");
  });

  it("gives the scorecard slot back when the room's code can't load", async () => {
    const complete = vi.fn().mockResolvedValue(scorecardResponse);
    let isDocAvailable = false;
    const retainDoc = async () => {
      if (!isDocAvailable) throw new DocUnavailableError("load_failed");
      return { doc: new Y.Doc(), release: () => undefined };
    };
    const harness = createHarness({ complete, retainDoc, maxScorecards: 1 });
    await harness.agent.tick();

    await harness.agent.endInterview();

    expect(complete).not.toHaveBeenCalled();
    expect(harness.room.interviewerScorecardsUsed).toBe(0);

    isDocAvailable = true;
    await harness.agent.endInterview();

    expect(harness.messagesOf(SocketEvents.SCORECARD_READY)).toHaveLength(1);
    expect(harness.room.interviewerScorecardsUsed).toBe(1);
  });

  it("counts a failed scorecard attempt against the cap", async () => {
    const complete = vi.fn().mockRejectedValue(new Error("boom"));
    const harness = createHarness({ complete, maxScorecards: 1 });
    await harness.agent.tick();
    await harness.agent.endInterview();
    await harness.agent.endInterview();

    expect(complete).toHaveBeenCalledTimes(1);
    expect(harness.room.interviewerScorecardsUsed).toBe(1);
    const errors = harness.messagesOf(SocketEvents.INTERVIEWER_ERROR);
    expect(errors.at(-1)?.payload).toMatchObject({ message: expect.stringContaining("limit") });
  });
});

describe("concurrent requests", () => {
  it("generates 1 scorecard when End interview is called twice without waiting", async () => {
    const { complete, resolveAll } = createDeferredCompletion();
    const harness = createHarness({ complete });
    await harness.agent.tick();

    const first = harness.agent.endInterview();
    const second = harness.agent.endInterview();
    await vi.waitFor(() => {
      expect(complete).toHaveBeenCalledTimes(1);
    });
    resolveAll(scorecardResponse);
    await Promise.all([first, second]);

    expect(complete).toHaveBeenCalledTimes(1);
    expect(harness.room.interviewerScorecardsUsed).toBe(1);
    expect(harness.messagesOf(SocketEvents.SCORECARD_READY)).toHaveLength(1);
  });

  it("keeps the cap when a new agent starts while a reply is still pending", async () => {
    const { complete, resolveAll } = createDeferredCompletion();
    const harness = createHarness({ complete, triggerConfig: { maxInterventions: 1 } });
    await harness.agent.tick();

    const pendingReply = harness.agent.handleUserMessage("Hash map.", "Cam");
    harness.agent.destroy();
    const next = new InterviewerAgent(harness.deps);
    await next.tick();
    await next.handleUserMessage("Still a hash map.", "Cam");

    await vi.waitFor(() => {
      expect(complete).toHaveBeenCalledTimes(1);
    });
    resolveAll(askResponse);
    await pendingReply;

    expect(complete).toHaveBeenCalledTimes(1);
    expect(harness.room.interviewerInterventionsUsed).toBe(1);
  });
});

describe("edit observation", () => {
  it("records Yjs document edits as trigger signals", async () => {
    const harness = createHarness();
    await harness.agent.tick();

    harness.doc.getText("monaco").insert(0, "def twoSum(nums, target):\n    seen = {}\n");

    harness.advance(120_000);
    await harness.agent.tick();

    // premature coding: user typed >=40 chars while awaiting approach
    expect(harness.deps.complete).toHaveBeenCalledTimes(1);
    const call = (harness.deps.complete as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(call[0][1].content).toContain("without explaining their approach");
  });

  it("waits for a doc that is still loading before it prompts the model", async () => {
    const doc = new Y.Doc();
    doc.getText("monaco").insert(0, "def twoSum(nums, target): pass");
    let finishLoad = (): void => {};
    const retainDoc = vi.fn(
      () =>
        new Promise<DocLease>((resolve) => {
          finishLoad = () => resolve({ doc, release: () => undefined });
        }),
    );
    const harness = createHarness({ retainDoc });
    await harness.agent.tick();

    const reply = harness.agent.handleUserMessage("I'll use a hash map.", "Cam");
    finishLoad();
    await reply;

    const call = (harness.deps.complete as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(JSON.stringify(call?.[0])).toContain("def twoSum(nums, target): pass");
  });

  it("stays silent without an LLM call when the room's code can't load", async () => {
    const retainDoc = vi.fn().mockRejectedValue(new DocUnavailableError("load_failed"));
    const harness = createHarness({ retainDoc });
    await harness.agent.tick();

    await harness.agent.handleUserMessage("I'll use a hash map.", "Cam");

    expect(harness.deps.reserveLLMCall).not.toHaveBeenCalled();
    expect(harness.deps.complete).not.toHaveBeenCalled();
    expect(harness.room.interviewerInterventionsUsed).toBe(0);
    expect(harness.room.interviewerLastInterventionAt).toBeNull();
  });

  it("releases its doc lease when destroyed", async () => {
    const release = vi.fn();
    const harness = createHarness({ retainDoc: async () => ({ doc: new Y.Doc(), release }) });
    await harness.agent.tick();
    await harness.agent.handleUserMessage("I'll use a hash map.", "Cam");

    harness.agent.destroy();

    expect(release).toHaveBeenCalledTimes(1);
  });
});

describe("execution results", () => {
  it.each([
    "interview",
    "collaboration",
  ] as const)("uses the right running timer for a solved %s problem", async (mode) => {
    const room = new Room("abc-def", mode);
    room.interviewerEnabled = true;
    room.problemId = problem.id;
    room.interviewStartedAt = new Date(900_000);
    const harness = createHarness({
      room,
      rooms: { get: async () => room, update: async (mutate) => mutate(room) },
      complete: vi.fn().mockResolvedValue(scorecardResponse),
    });
    await harness.agent.tick();
    harness.advance(10_000);
    await harness.agent.handleExecutionResult({
      type: "submit",
      passed: 1,
      total: 1,
      firstFailure: null,
    });
    await vi.waitFor(() => {
      expect(harness.messagesOf(SocketEvents.SCORECARD_READY)[0]?.payload).toMatchObject({
        durationMs: mode === "interview" ? 110_000 : 10_000,
        problemCount: 1,
      });
    });
  });

  it("generates a scorecard when a submit passes all tests", async () => {
    const complete = vi
      .fn()
      .mockResolvedValueOnce(askResponse) // approach reply
      .mockResolvedValueOnce(scorecardResponse);
    const harness = createHarness({ complete });
    await harness.agent.tick();
    await harness.agent.handleUserMessage("Hash map.", "Cam");

    const submit: SubmitResult = { type: "submit", passed: 10, total: 10, firstFailure: null };
    harness.agent.handleExecutionResult(submit);
    await vi.waitFor(() => {
      expect(harness.messagesOf(SocketEvents.SCORECARD_READY)).toHaveLength(1);
    });

    expect(harness.messagesOf(SocketEvents.SCORECARD_PENDING)).toHaveLength(1);
    const scorecard = harness.messagesOf(SocketEvents.SCORECARD_READY)[0]?.payload as {
      correctness: { score: number };
      problemTitle: string;
    };
    expect(scorecard.correctness.score).toBe(4);
    expect(scorecard.problemTitle).toBe("Two Sum");
    expect(harness.agent.getStatePayload().phase).toBe("wrapped");
  });

  it("asks about failures after a failed run, bypassing cooldown", async () => {
    const harness = createHarness();
    await harness.agent.tick();
    await harness.agent.handleUserMessage("Hash map.", "Cam"); // starts cooldown

    harness.agent.handleExecutionResult({
      type: "run",
      passed: 1,
      total: 3,
      cases: [],
      userStdout: "",
    });
    await vi.waitFor(() => {
      expect(harness.deps.complete).toHaveBeenCalledTimes(2);
    });
  });
});
