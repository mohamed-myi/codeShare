import type { InterviewerMessage, Problem, Scorecard } from "@codeshare/shared";
import { INTERVIEWER_LIMITS } from "@codeshare/shared";
import type { ScorecardStep, StoredInterviewerState } from "../interviewerState.js";

export const PROBLEM_ID = "00000000-0000-4000-8000-000000000001";
export const OTHER_PROBLEM_ID = "00000000-0000-4000-8000-000000000002";

export const problem: Problem = {
  id: PROBLEM_ID,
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
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

export const askResponse = JSON.stringify({
  action: "ask",
  message: "What is the complexity of that loop?",
  lineRef: 2,
});

export const scorecardResponse = JSON.stringify({
  complexity: { score: 3, evidence: [] },
  codeQuality: { score: 3, evidence: [] },
  edgeCases: { score: 3, evidence: [] },
  communication: { score: 3, evidence: [] },
  summary: "Solid.",
  strengths: [],
  improvements: [],
});

/** A scorecard as ScorecardService builds it, with `text` in every free-text field. */
export function scorecard(text = "Solid."): Scorecard {
  const dimension = { score: 3, evidence: [text] };
  return {
    correctness: {
      score: 2,
      passed: 1,
      total: 3,
      runAttempts: 1,
      submitAttempts: 0,
      customTestsAdded: 1,
    },
    complexity: dimension,
    codeQuality: dimension,
    edgeCases: dimension,
    communication: dimension,
    summary: text,
    strengths: [text],
    improvements: [text],
    problemTitle: "Two Sum",
    durationMs: 60_000,
    generatedAt: "2026-01-01T00:10:00.000Z",
  };
}

export function generatedScorecard(text?: string): Extract<ScorecardStep, { step: "generated" }> {
  return { step: "generated", scorecard: scorecard(text) };
}

export function message(index: number, text = `message ${index}`): InterviewerMessage {
  return {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    role: index % 2 === 0 ? "interviewer" : "user",
    text,
    timestamp: "2026-01-01T00:00:00.000Z",
    authorName: index % 2 === 0 ? "AI interviewer" : "Cam",
    problemId: PROBLEM_ID,
    ...(index % 2 === 0 ? { trigger: "user_message" as const, lineRef: 3 } : {}),
  };
}

export function storedState(
  overrides: Partial<StoredInterviewerState> = {},
): StoredInterviewerState {
  return {
    sessionId: "session-1",
    phase: "coding",
    transcript: [message(0), message(1)],
    armedProblemId: PROBLEM_ID,
    sessionStartedAt: 1_000,
    codingStartedAt: 2_000,
    history: {
      runAttempts: 1,
      submitAttempts: 0,
      bestPassed: 1,
      bestTotal: 3,
      solved: false,
      customTestsAdded: 1,
    },
    edits: [{ at: 2_500, sizeDelta: 4, line: 2 }],
    lastEditAt: 2_500,
    charsSinceLastAnalysis: 4,
    scorecard: { step: "none" },
    lastScorecard: null,
    ...overrides,
  };
}

// A 300-token model reply at about 4 characters a token is longer than a user message.
const LONGEST_MESSAGE_CHARS = Math.max(INTERVIEWER_LIMITS.MAX_USER_MESSAGE_CHARS, 1_200);
// A scorecard reply has at most 1,200 tokens (about 4,800 characters); each field gets all of it.
const LONGEST_SCORECARD_CHARS = 4_800;

/** A state at every size limit, with text that JSON escapes to 6 bytes per character. */
export function largestLegalState(): StoredInterviewerState {
  const text = "\u0001".repeat(LONGEST_MESSAGE_CHARS);
  return storedState({
    transcript: Array.from({ length: INTERVIEWER_LIMITS.MAX_TRANSCRIPT_MESSAGES }, (_, index) =>
      message(index, text),
    ),
    edits: Array.from({ length: 300 }, (_, index) => ({
      at: 1_700_000_000_000 + index,
      sizeDelta: -1_000_000,
      line: 1_000_000,
    })),
    phase: "wrapped",
    scorecard: generatedScorecard("\u0001".repeat(LONGEST_SCORECARD_CHARS)),
    lastScorecard: scorecard("\u0001".repeat(LONGEST_SCORECARD_CHARS)),
  });
}
