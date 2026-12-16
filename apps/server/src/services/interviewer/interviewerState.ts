import type {
  InterviewerMessage,
  InterviewerRole,
  InterviewerStatePayload,
  InterviewerTrigger,
  Scorecard,
} from "@codeshare/shared";
import {
  displayNameSchema,
  INTERVIEWER_AUTHOR_NAME,
  INTERVIEWER_LIMITS,
  scorecardSchema,
} from "@codeshare/shared";
import { z } from "zod";
import type { ExecutionHistory } from "./ScorecardService.js";
import type { EditEvent } from "./triggerEngine.js";

export type InterviewerPhase = InterviewerStatePayload["phase"];
/**
 * Where a scorecard is, so a runner that takes over finishes it instead of starting again.
 * - pending: the room may be waiting for it; a runner that resumes it tells the room it failed.
 * - generated: made but not confirmed sent; a runner that resumes it sends it again.
 * - announced: sent; the session can end.
 */
export type ScorecardStep =
  | { step: "none" }
  | { step: "pending" }
  | { step: "generated"; scorecard: Scorecard }
  | { step: "announced" };

export const EDIT_BUFFER_LIMIT = 300;
// The largest legal state (200 escaped messages, 300 edits, a scorecard in progress and the
// last scorecard, each at most 1,200 tokens) is about 1.7 MiB.
export const INTERVIEWER_STATE_MAX_BYTES = 2 * 1024 * 1024;

/** What the agent needs to continue a session on another instance. */
export interface AgentSnapshot {
  phase: InterviewerPhase;
  transcript: InterviewerMessage[];
  armedProblemId: string | null;
  sessionStartedAt: number | null;
  codingStartedAt: number | null;
  history: ExecutionHistory;
  edits: EditEvent[];
  lastEditAt: number | null;
  charsSinceLastAnalysis: number;
  scorecard: ScorecardStep;
  /** The room's last scorecard, kept across sessions so a join can offer it again. */
  lastScorecard: Scorecard | null;
}

/** The stored form: the snapshot plus the room session it belongs to. */
export interface StoredInterviewerState extends AgentSnapshot {
  sessionId: string | null;
}

export type InterviewerStateInvalidReason = "too_large" | "not_json" | "invalid";

export class InterviewerStateInvalidError extends Error {
  override readonly name = "InterviewerStateInvalidError";
  readonly reason: InterviewerStateInvalidReason;

  constructor(reason: InterviewerStateInvalidReason, options?: { cause?: unknown }) {
    super(`Stored interviewer state is unusable: ${reason}`, options);
    this.reason = reason;
  }
}

// Records keyed by the shared unions, so a new member fails the type check here.
const ROLES: Record<InterviewerRole, true> = { interviewer: true, user: true };
const TRIGGERS: Record<InterviewerTrigger, true> = {
  session_start: true,
  approach_reply: true,
  premature_coding: true,
  milestone: true,
  idle_stall: true,
  churn: true,
  execution_failed: true,
  user_message: true,
  solved: true,
};
const PHASES: Record<InterviewerPhase, true> = {
  awaiting_approach: true,
  coding: true,
  wrapped: true,
};

const countSchema = z.number().int().nonnegative();
const timeSchema = z.number().int().nonnegative().nullable();

// authorName and problemId are optional so a state stored before they existed still loads;
// storedStateSchema fills them in.
const messageSchema = z.object({
  id: z.string().min(1),
  role: z.enum(keysOf(ROLES)),
  text: z.string(),
  timestamp: z.string().min(1),
  authorName: displayNameSchema.optional(),
  problemId: z.string().min(1).optional(),
  lineRef: z.number().int().positive().optional(),
  trigger: z.enum(keysOf(TRIGGERS)).optional(),
});

const historySchema: z.ZodType<ExecutionHistory> = z.object({
  runAttempts: countSchema,
  submitAttempts: countSchema,
  bestPassed: countSchema,
  bestTotal: countSchema,
  solved: z.boolean(),
  customTestsAdded: countSchema,
});

const editSchema: z.ZodType<EditEvent> = z.object({
  at: z.number().int(),
  sizeDelta: z.number().int(),
  line: z.number().int().positive(),
});

const scorecardStepSchema: z.ZodType<ScorecardStep> = z.discriminatedUnion("step", [
  z.object({ step: z.literal("none") }),
  z.object({ step: z.literal("pending") }),
  z.object({ step: z.literal("generated"), scorecard: scorecardSchema }),
  z.object({ step: z.literal("announced") }),
]);

// Unknown keys are dropped, so a state from a newer release still loads.
const storedStateSchema = z.object({
  sessionId: z.string().min(1).nullable(),
  phase: z.enum(keysOf(PHASES)),
  transcript: z.array(messageSchema).max(INTERVIEWER_LIMITS.MAX_TRANSCRIPT_MESSAGES),
  armedProblemId: z.string().min(1).nullable(),
  sessionStartedAt: timeSchema,
  codingStartedAt: timeSchema,
  history: historySchema,
  edits: z.array(editSchema).max(EDIT_BUFFER_LIMIT),
  lastEditAt: timeSchema,
  charsSinceLastAnalysis: countSchema,
  scorecard: scorecardStepSchema,
  // Missing in states stored before it existed; a stored scorecard that no longer parses
  // becomes null rather than making the whole state unusable.
  lastScorecard: scorecardSchema.nullable().catch(null),
});

const OLD_USER_AUTHOR_NAME = "Candidate";

/** The problem id of an old message stored with none, when the session had none armed. */
export const LEGACY_PROBLEM_ID = "legacy";

/**
 * Fills in the author and problem of messages stored before they were kept: the AI's name or
 * a generic one, and the session's armed problem, or LEGACY_PROBLEM_ID when none is armed.
 */
function withAuthorAndProblem(state: z.infer<typeof storedStateSchema>): StoredInterviewerState {
  const transcript: InterviewerMessage[] = [];
  for (const message of state.transcript) {
    const problemId = message.problemId ?? state.armedProblemId ?? LEGACY_PROBLEM_ID;
    const authorName =
      message.authorName ??
      (message.role === "interviewer" ? INTERVIEWER_AUTHOR_NAME : OLD_USER_AUTHOR_NAME);
    transcript.push({ ...message, authorName, problemId });
  }
  return { ...state, transcript };
}

/** Serializes a state; throws InterviewerStateInvalidError when it is over the size cap. */
export function encodeInterviewerState(state: StoredInterviewerState): string {
  const raw = JSON.stringify(state);
  if (Buffer.byteLength(raw) > INTERVIEWER_STATE_MAX_BYTES) {
    throw new InterviewerStateInvalidError("too_large");
  }
  return raw;
}

/** Parses and validates stored text; throws InterviewerStateInvalidError when it is unusable. */
export function decodeInterviewerState(raw: string): StoredInterviewerState {
  if (Buffer.byteLength(raw) > INTERVIEWER_STATE_MAX_BYTES) {
    throw new InterviewerStateInvalidError("too_large");
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    throw new InterviewerStateInvalidError("not_json", { cause: error });
  }
  const parsed = storedStateSchema.safeParse(value);
  if (!parsed.success) throw new InterviewerStateInvalidError("invalid", { cause: parsed.error });
  return withAuthorAndProblem(parsed.data);
}

function keysOf<K extends string>(record: Record<K, true>): [K, ...K[]] {
  return Object.keys(record) as [K, ...K[]];
}
