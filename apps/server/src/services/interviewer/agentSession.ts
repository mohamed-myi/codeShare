import crypto from "node:crypto";
import type { ExecutionResult, InterviewerMessage, InterviewerTrigger } from "@codeshare/shared";
import { INTERVIEWER_AUTHOR_NAME, INTERVIEWER_LIMITS } from "@codeshare/shared";
import {
  type AgentSnapshot,
  EDIT_BUFFER_LIMIT,
  type StoredInterviewerState,
} from "./interviewerState.js";
import type { ExecutionHistory } from "./ScorecardService.js";
import type { EditEvent } from "./triggerEngine.js";

export interface MessageInput {
  role: InterviewerMessage["role"];
  text: string;
  // The sender's display name. Absent for the AI interviewer, which gets its own name.
  authorName?: string;
  trigger?: InterviewerTrigger;
  lineRef?: number;
  // The problem the message is about. Absent means the armed problem.
  problemId?: string;
}

function emptyHistory(): ExecutionHistory {
  return {
    runAttempts: 0,
    submitAttempts: 0,
    bestPassed: 0,
    bestTotal: 0,
    solved: false,
    customTestsAdded: 0,
  };
}

/** A session that hasn't armed a problem yet. */
export function idleSession(): AgentSnapshot {
  return {
    phase: "awaiting_approach",
    transcript: [],
    armedProblemId: null,
    sessionStartedAt: null,
    codingStartedAt: null,
    history: emptyHistory(),
    edits: [],
    lastEditAt: null,
    charsSinceLastAnalysis: 0,
    scorecard: { step: "none" },
    lastScorecard: null,
  };
}

/**
 * The stored session to resume. For a new session after End and a problem switch, an idle
 * session with the ended one's transcript; otherwise null.
 */
export function sessionToRun(
  stored: StoredInterviewerState | null,
  next: { sessionId: string; endedProblemId: string | null },
): AgentSnapshot | null {
  if (!stored) return null;
  if (stored.sessionId === next.sessionId) return stored;
  const hasEnded =
    stored.scorecard.step === "announced" && stored.armedProblemId === next.endedProblemId;
  return hasEnded
    ? { ...idleSession(), transcript: stored.transcript, lastScorecard: stored.lastScorecard }
    : null;
}

/** A fresh session for a newly armed problem; the transcript carries over, as before. */
export function armedSession(
  previous: AgentSnapshot,
  problemId: string,
  now: number,
): AgentSnapshot {
  return {
    ...idleSession(),
    transcript: previous.transcript,
    lastScorecard: previous.lastScorecard,
    armedProblemId: problemId,
    sessionStartedAt: now,
    codingStartedAt: now,
  };
}

/**
 * Appends a message tagged with its own problem, or else the armed problem. Throws when no
 * problem is armed.
 */
export function appendMessage(session: AgentSnapshot, input: MessageInput): InterviewerMessage {
  const problemId = input.problemId ?? session.armedProblemId;
  if (problemId === null) {
    throw new Error("Cannot add an interviewer message before a problem is armed");
  }
  const message: InterviewerMessage = {
    id: crypto.randomUUID(),
    role: input.role,
    text: input.text,
    timestamp: new Date().toISOString(),
    authorName: input.authorName ?? INTERVIEWER_AUTHOR_NAME,
    problemId,
    ...(input.lineRef !== undefined ? { lineRef: input.lineRef } : {}),
    ...(input.trigger !== undefined ? { trigger: input.trigger } : {}),
  };
  session.transcript.push(message);
  const overflow = session.transcript.length - INTERVIEWER_LIMITS.MAX_TRANSCRIPT_MESSAGES;
  if (overflow > 0) {
    session.transcript.splice(0, overflow);
  }
  return message;
}

export function recordEdit(session: AgentSnapshot, edit: EditEvent): void {
  session.edits.push(edit);
  if (session.edits.length > EDIT_BUFFER_LIMIT) {
    session.edits.splice(0, session.edits.length - EDIT_BUFFER_LIMIT);
  }
  session.lastEditAt = edit.at;
  session.charsSinceLastAnalysis += Math.abs(edit.sizeDelta);
}

export function recordExecution(history: ExecutionHistory, result: ExecutionResult): void {
  if (result.type === "run") {
    history.runAttempts += 1;
  } else {
    history.submitAttempts += 1;
  }
  if (result.total >= history.bestTotal && result.passed > history.bestPassed) {
    history.bestPassed = result.passed;
    history.bestTotal = result.total;
  } else if (history.bestTotal === 0) {
    history.bestTotal = result.total;
    history.bestPassed = result.passed;
  }
}

/** Moves to coding the first time the candidate does something other than talk. */
export function startCoding(session: AgentSnapshot, now: number): void {
  if (session.phase === "awaiting_approach") {
    session.phase = "coding";
    session.codingStartedAt = now;
  }
}
