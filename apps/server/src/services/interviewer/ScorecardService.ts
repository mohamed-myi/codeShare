import type {
  InterviewerMessage,
  Problem,
  Scorecard,
  ScorecardCorrectness,
} from "@codeshare/shared";
import { scorecardLLMSchema } from "@codeshare/shared";
import type { OpenAICompleteOptions, OpenAIMessage } from "../../clients/OpenAIClient.js";
import { buildScorecardMessages, SCORECARD_JSON_SCHEMA } from "./prompts.js";

export interface ExecutionHistory {
  runAttempts: number;
  submitAttempts: number;
  bestPassed: number;
  bestTotal: number;
  solved: boolean;
  customTestsAdded: number;
}

export interface ScorecardServiceDeps {
  complete: (messages: OpenAIMessage[], options?: OpenAICompleteOptions) => Promise<string>;
}

/**
 * Correctness is computed from what actually happened, never asked of the
 * model: execution results are ground truth the LLM could hallucinate.
 */
export function computeCorrectness(history: ExecutionHistory): ScorecardCorrectness {
  let score = 1;
  if (history.solved) {
    score = history.submitAttempts <= 2 ? 4 : 3;
  } else if (history.bestTotal > 0 && history.bestPassed > 0) {
    score = history.bestPassed >= history.bestTotal / 2 ? 2 : 1;
  }

  return {
    score,
    passed: history.bestPassed,
    total: history.bestTotal,
    runAttempts: history.runAttempts,
    submitAttempts: history.submitAttempts,
    customTestsAdded: history.customTestsAdded,
  };
}

export function summarizeExecutionHistory(history: ExecutionHistory): string {
  const outcome = history.solved
    ? "Solved: all hidden test cases passed."
    : `Not fully solved: best result ${history.bestPassed}/${history.bestTotal} test cases.`;
  return [
    outcome,
    `Run attempts: ${history.runAttempts}. Submit attempts: ${history.submitAttempts}.`,
    `Custom test cases added by candidate: ${history.customTestsAdded}.`,
  ].join(" ");
}

export interface GenerateScorecardInput {
  problem: Problem;
  code: string;
  transcript: InterviewerMessage[];
  history: ExecutionHistory;
  durationMs: number;
}

export async function generateScorecard(
  deps: ScorecardServiceDeps,
  input: GenerateScorecardInput,
): Promise<Scorecard> {
  const messages = buildScorecardMessages({
    problem: input.problem,
    code: input.code,
    transcript: input.transcript,
    executionSummary: summarizeExecutionHistory(input.history),
  });

  const raw = await deps.complete(messages, {
    jsonSchema: SCORECARD_JSON_SCHEMA,
    temperature: 0.2,
    maxTokens: 1_200,
  });

  const llmPortion = scorecardLLMSchema.parse(JSON.parse(raw));

  const problems = new Set(input.transcript.map((message) => message.problemId));
  problems.delete("legacy");
  problems.add(input.problem.id);
  return {
    ...llmPortion,
    problemCount: problems.size,
    correctness: computeCorrectness(input.history),
    problemTitle: input.problem.title,
    durationMs: input.durationMs,
    generatedAt: new Date().toISOString(),
  };
}
