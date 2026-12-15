import { z } from "zod";
import {
  CONNECT_REFUSAL_CODES,
  INTERVIEW_TIMER_LIMITS,
  INTERVIEWER_LIMITS,
  JOIN_REJECTION_CODES,
  ROOM_CODE,
} from "./constants.js";
import { ExecutionErrorType, ExecutionType, RoomMode, UserRole } from "./enums.js";
import { normalizeLeetCodeUrl } from "./leetcodeUrl.js";
import type {
  ExecutionError,
  ExecutionResult,
  InterviewerHistoryPayload,
  InterviewerStatePayload,
} from "./types.js";

const roomCodePattern = new RegExp(
  `^[${ROOM_CODE.ALPHABET}]{${ROOM_CODE.SEGMENT_LENGTH}}-[${ROOM_CODE.ALPHABET}]{${ROOM_CODE.SEGMENT_LENGTH}}$`,
);

// --- Socket Event Payload Schemas ---

/** A display name as the server accepts it on join. */
export const displayNameSchema = z.string().trim().min(1).max(30);

const retryAfterSeconds = z.number().nonnegative();
export const eventRejectedPayloadSchema = z.object({
  event: z.string(),
  reason: z.string(),
  retryAfterSeconds: retryAfterSeconds.optional(),
  code: z.enum(JOIN_REJECTION_CODES).optional(),
});
export const connectRefusalDataSchema = z.discriminatedUnion("code", [
  z.object({ code: z.literal(CONNECT_REFUSAL_CODES.RATE_LIMITED), retryAfterSeconds }),
  z.object({ code: z.literal(CONNECT_REFUSAL_CODES.UNAVAILABLE) }),
  z.object({ code: z.literal(CONNECT_REFUSAL_CODES.ACCESS_REQUIRED) }),
]);
export type ConnectRefusalData = z.infer<typeof connectRefusalDataSchema>;

export const userJoinSchema = z.object({
  displayName: displayNameSchema,
  reconnectToken: z.string().optional(),
});

/** The payload of USER_JOINED. Tokens are empty in the copy sent to the rest of the room. */
export const userJoinedPayloadSchema = z.object({
  userId: z.string().min(1),
  displayName: z.string().min(1),
  role: z.enum(UserRole),
  mode: z.enum(RoomMode),
  reconnectToken: z.string(),
  yjsToken: z.string(),
  stateVersion: z.number().int().nonnegative(),
  isImportEnabled: z.boolean(),
  hintConsentSeconds: z.number().int().positive().optional(),
  // True when the person took a new seat. Only the copy sent to the others carries it.
  isArrival: z.boolean().optional(),
});

export const roomCodeSchema = z.string().trim().toLowerCase().regex(roomCodePattern);

export const problemSelectSchema = z.object({
  problemId: z.string().uuid(),
});

// The server resets to the room's current problem, so the event carries nothing.
export const editorResetSchema = z.strictObject({}).optional();

export const problemImportSchema = z.object({
  leetcodeUrl: z
    .string()
    .min(1)
    .transform((val, ctx) => {
      const result = normalizeLeetCodeUrl(val);
      if (!result) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "URL must be a valid LeetCode problem URL (e.g. leetcode.com/problems/two-sum)",
        });
        return z.NEVER;
      }
      return result.canonicalUrl;
    }),
});

export const testcaseAddSchema = z.object({
  input: z.record(z.string(), z.unknown()),
  expectedOutput: z.unknown(),
});

export const hintChunkSchema = z.object({
  text: z.string(),
});

export const hintResponseSchema = z.object({
  requestId: z.string().uuid(),
});

/** Store version of the room commit an event came from. See StateVersioned. */
export const stateVersionSchema = z.number().int().nonnegative();

export const hintRequestExpiresInMsSchema = z.number().int().nonnegative();

export const hintPendingPayloadSchema = z.object({
  expiresInMs: hintRequestExpiresInMsSchema,
  requestId: z.string().min(1),
  requestedBy: z.string().min(1),
  displayName: displayNameSchema,
  hintsUsed: z.number().int().nonnegative(),
  hintLimit: z.number().int().nonnegative(),
  stateVersion: stateVersionSchema.optional(),
});

export const hintDeniedPayloadSchema = z.object({
  reason: z.enum(["declined", "expired"]),
  stateVersion: stateVersionSchema.optional(),
});

export const solutionRevealedPayloadSchema = z.object({
  solution: z.string(),
  // Optional, since servers released before it was added don't send it.
  problemId: z.string().min(1).optional(),
  stateVersion: stateVersionSchema.optional(),
});

export type SolutionRevealedPayload = z.infer<typeof solutionRevealedPayloadSchema>;

/** Room state's isSolutionShown. Clients treat an absent or invalid value as false. */
export const isSolutionShownSchema = z.boolean();

/** Room state's hintTexts. Clients ignore an invalid value and keep their list. */
export const hintTextsSchema = z.array(z.string());

/** The shown solution in a join's problem:loaded. Clients ignore an invalid value. */
export const joinSolutionSchema = z.string();

// Milliseconds until the run's claim goes stale, measured when the server sends it.
const executionStaleInMsSchema = z.number().nonnegative();

const executionTypeSchema = z.enum([ExecutionType.RUN, ExecutionType.SUBMIT]);

export const executionStartedPayloadSchema = z.object({
  executionType: executionTypeSchema,
  // The display name of the person who started it. Older servers don't send it.
  startedBy: displayNameSchema.optional(),
  // Optional, since servers released before it was added don't send it.
  executionStaleInMs: executionStaleInMsSchema.optional(),
  stateVersion: stateVersionSchema.optional(),
});

export type ExecutionStartedPayload = z.infer<typeof executionStartedPayloadSchema>;

/** Who started the run in progress, and which action. Null with no run. */
export const executionStartedBySchema = z
  .object({
    displayName: displayNameSchema,
    executionType: executionTypeSchema,
  })
  .nullable();

export type ExecutionStartedBy = z.infer<typeof executionStartedBySchema>;

/**
 * Whether a problem has a stored solution. An invalid value counts as false, so a client never
 * offers Show solution on a malformed load (R-1, R-21).
 */
export const hasSolutionSchema = z.boolean().catch(false);

/**
 * The fields a problem load carries only for a real pick or switch. A join, reload or
 * reconnect sends the current problem without them.
 */
export const problemLoadedPickSchema = z.object({
  pickedBy: displayNameSchema.optional(),
  isSwitch: z.boolean().optional(),
  isEditorReset: z.boolean().optional(),
});

export type ProblemLoadedPick = z.infer<typeof problemLoadedPickSchema>;

/** Sent to the others when a person presses Leave room or stays gone past the grace period. */
export const userDepartedPayloadSchema = z.object({
  userId: z.string().min(1),
  displayName: displayNameSchema,
  stateVersion: stateVersionSchema.optional(),
});

export type UserDepartedPayload = z.infer<typeof userDepartedPayloadSchema>;

/**
 * The server's ack to a leave, sent once the leave is saved or failed. The client waits for it,
 * with a short timeout, before it closes the socket, so the leave isn't lost to the disconnect.
 */
export const roomLeaveAckSchema = z.object({
  ok: z.boolean(),
});

export type RoomLeaveAck = z.infer<typeof roomLeaveAckSchema>;

/** Sent to the room each time the running claim's stale clock restarts. */
export const executionRenewedPayloadSchema = z.object({
  executionStaleInMs: executionStaleInMsSchema,
  stateVersion: stateVersionSchema.optional(),
});

export type ExecutionRenewedPayload = z.infer<typeof executionRenewedPayloadSchema>;

/** Sent to a destroyed room's sockets just before they are disconnected. */
export const roomClosedPayloadSchema = z.object({
  reason: z.string().min(1),
});

export type RoomClosedPayload = z.infer<typeof roomClosedPayloadSchema>;

/** The fields of a full room state that a client orders it by. Other fields pass unchecked. */
export const roomStateOrderSchema = z.object({
  roomCode: z.string().min(1),
  createdAt: z.string().min(1),
  // Optional, since servers released before it was added don't send it.
  stateVersion: stateVersionSchema.optional(),
});

export type RoomStateOrder = z.infer<typeof roomStateOrderSchema>;

// --- Interview Timer Schemas ---

/** A timer target in whole minutes, in the allowed range. */
export const interviewTargetMinutesSchema = z
  .number()
  .int()
  .min(INTERVIEW_TIMER_LIMITS.MIN_TARGET_MINUTES)
  .max(INTERVIEW_TIMER_LIMITS.MAX_TARGET_MINUTES);

/** Sent by the interviewer to set the timer's target. */
export const interviewTargetSetSchema = z.object({
  minutes: interviewTargetMinutesSchema,
});

export type InterviewTargetSetPayload = z.infer<typeof interviewTargetSetSchema>;

/** Sent to the others when the interviewer sets a new target. */
export const interviewTargetChangedPayloadSchema = z.object({
  minutes: interviewTargetMinutesSchema,
  setBy: displayNameSchema,
  stateVersion: stateVersionSchema.optional(),
});

export type InterviewTargetChangedPayload = z.infer<typeof interviewTargetChangedPayloadSchema>;

/** Sent to the room once when End stops the interview timer. */
export const interviewEndedPayloadSchema = z.object({
  endedBy: displayNameSchema,
  stateVersion: stateVersionSchema.optional(),
});

export type InterviewEndedPayload = z.infer<typeof interviewEndedPayloadSchema>;

/**
 * The interview timer in room state. The elapsed time is measured by the server when it sends
 * the state, so clients with wrong clocks still show the same time.
 */
export const interviewTimerStateSchema = z.object({
  // Set at the first problem pick in an interview room. Null before it.
  interviewStartedAt: z.iso.datetime().nullable(),
  // Set when the interviewer presses End interview. Null before it.
  interviewEndedAt: z.iso.datetime().nullable(),
  interviewTargetMinutes: interviewTargetMinutesSchema.nullable(),
  interviewElapsedMs: z.number().int().nonnegative(),
});

export type InterviewTimerState = z.infer<typeof interviewTimerStateSchema>;

// --- Execution Result Schemas ---

const caseResultSchema = z.object({
  index: z.number().int().min(0),
  passed: z.boolean(),
  elapsedMs: z.number().min(0),
  got: z.string().optional(),
  expected: z.string().optional(),
  error: z.string().optional(),
  isErrorTruncated: z.boolean().optional(),
  input: z.string().optional(),
  slow: z.boolean().optional(),
});

const runResultSchema = z.object({
  type: z.literal("run"),
  passed: z.number().int().min(0),
  total: z.number().int().min(0),
  cases: z.array(caseResultSchema),
  userStdout: z.string(),
  output: z.object({ hasTruncatedUserStdout: z.boolean() }).optional(),
});

const submitResultSchema = z.object({
  type: z.literal("submit"),
  passed: z.number().int().min(0),
  total: z.number().int().min(0),
  firstFailure: z
    .object({
      index: z.number().int().min(0),
      input: z.string(),
      got: z.string(),
      expected: z.string(),
      isErrorTruncated: z.boolean().optional(),
    })
    .nullable(),
});

/** The payload of EXECUTION_ERROR. */
export const executionErrorSchema: z.ZodType<ExecutionError> = z.object({
  errorType: z.enum(ExecutionErrorType),
  message: z.string(),
  isRunStillActive: z.boolean().optional(),
  stateVersion: stateVersionSchema.optional(),
});

export const executionResultSchema: z.ZodType<ExecutionResult> = z.discriminatedUnion("type", [
  runResultSchema,
  submitResultSchema,
]);

// --- AI Interviewer Schemas ---

export const interviewerTogglePayloadSchema = z.object({
  enabled: z.boolean(),
});

export const interviewerUserMessageSchema = z.object({
  text: z.string().trim().min(1).max(INTERVIEWER_LIMITS.MAX_USER_MESSAGE_CHARS),
});

const interviewerTriggerSchema = z.enum([
  "session_start",
  "approach_reply",
  "premature_coding",
  "milestone",
  "idle_stall",
  "churn",
  "execution_failed",
  "user_message",
  "solved",
]);

/** One chat message. The server sets the author and the problem. */
export const interviewerMessageSchema = z.object({
  id: z.string().min(1),
  role: z.enum(["interviewer", "user"]),
  text: z.string(),
  timestamp: z.string().min(1),
  authorName: z.string().trim().min(1),
  problemId: z.string().min(1),
  lineRef: z.number().int().positive().optional(),
  trigger: interviewerTriggerSchema.optional(),
});

/** The payload of INTERVIEWER_STATE. Each transcript message carries its author and problem. */
export const interviewerStatePayloadSchema: z.ZodType<InterviewerStatePayload> = z.object({
  enabled: z.boolean(),
  phase: z.enum(["awaiting_approach", "coding", "wrapped"]),
  interventionsUsed: z.number().int().nonnegative(),
  interventionLimit: z.number().int().nonnegative(),
  transcript: z.array(interviewerMessageSchema).max(INTERVIEWER_LIMITS.MAX_TRANSCRIPT_MESSAGES),
  stateVersion: stateVersionSchema.optional(),
});

// LLM structured output for one intervention decision. json_schema mode emits
// null (not undefined) for absent optional fields, so lineRef must be nullish.
export const interventionResponseSchema = z.object({
  action: z.enum(["ask", "nudge", "praise", "none"]),
  message: z.string(),
  lineRef: z.number().int().positive().nullish(),
});

const scoreSchema = z.number().int().min(1).max(4);

const scorecardDimensionSchema = z.object({
  score: scoreSchema,
  evidence: z.array(z.string()),
});

// The LLM-scored portion of the scorecard; correctness is computed
// deterministically from execution history and never trusted to the model.
export const scorecardLLMSchema = z.object({
  complexity: scorecardDimensionSchema,
  codeQuality: scorecardDimensionSchema,
  edgeCases: scorecardDimensionSchema,
  communication: scorecardDimensionSchema,
  summary: z.string(),
  strengths: z.array(z.string()),
  improvements: z.array(z.string()),
});

export const scorecardSchema = scorecardLLMSchema.extend({
  correctness: z.object({
    score: scoreSchema,
    passed: z.number().int().min(0),
    total: z.number().int().min(0),
    runAttempts: z.number().int().min(0),
    submitAttempts: z.number().int().min(0),
    customTestsAdded: z.number().int().min(0),
  }),
  problemTitle: z.string(),
  problemCount: z.number().int().positive().optional(),
  durationMs: z.number().min(0),
  generatedAt: z.string(),
});

export const interviewerHistoryPayloadSchema: z.ZodType<InterviewerHistoryPayload> = z.object({
  phase: z.enum(["awaiting_approach", "coding", "wrapped"]),
  transcript: z.array(interviewerMessageSchema).max(INTERVIEWER_LIMITS.MAX_TRANSCRIPT_MESSAGES),
  lastScorecard: scorecardSchema.nullable(),
  stateVersion: stateVersionSchema.optional(),
});

// --- Status Page Schemas ---

const circuitStateSchema = z.enum(["closed", "open", "half_open"]);

const statusLatencySummarySchema = z.object({
  p50: z.number(),
  p95: z.number(),
  p99: z.number(),
  count: z.number().int().min(0),
});

const statusSnapshotSchema = z.object({
  timestamp: z.string(),
  activeRooms: z.number().int().min(0),
  socketConnections: z.number().int().min(0),
  yjsConnections: z.number().int().min(0),
  executionsToday: z.number().int().min(0),
  executionLatency: statusLatencySummarySchema.nullable(),
  heapUsedMB: z.number().min(0),
  rssMB: z.number().min(0),
  eventLoopLagMs: z.number().min(0),
});

const statusHistoryBucketSchema = z.object({
  bucketTs: z.string(),
  activeRooms: z.number().int().min(0),
  socketConnections: z.number().int().min(0),
  executionsCompleted: z.number().int().min(0),
  executionLatencyP50: z.number().nullable(),
  executionLatencyP95: z.number().nullable(),
  heapUsedMB: z.number().min(0),
  eventLoopLagMs: z.number().min(0),
});

export const statusResponseSchema = z.object({
  status: z.enum(["ok", "degraded"]),
  uptimeSeconds: z.number().min(0),
  version: z.string(),
  startedAt: z.string(),
  current: statusSnapshotSchema,
  dependencies: z.array(
    z.object({
      name: z.string(),
      circuitState: circuitStateSchema,
      available: z.boolean(),
    }),
  ),
  counters: z.object({
    roomsCreatedToday: z.number().int().min(0),
    hintsDeliveredToday: z.number().int().min(0),
    interviewerInterventionsToday: z.number().int().min(0),
    scorecardsGeneratedToday: z.number().int().min(0),
    rateLimitRejectionsToday: z.number().int().min(0),
  }),
  history: z.array(statusHistoryBucketSchema),
});

// --- Room Schemas ---

export const roomCreateSchema = z.object({
  mode: z.enum(["collaboration", "interview"]),
  displayName: z.string().trim().min(1).max(30),
});

/** GET /api/rooms/:roomCode. hostDisplayName is absent or null when the host isn't known. */
export const roomInfoResponseSchema = z.object({
  exists: z.boolean(),
  mode: z.enum(RoomMode).optional(),
  userCount: z.number().int().nonnegative().optional(),
  maxUsers: z.number().int().positive().optional(),
  hostDisplayName: displayNameSchema.nullish(),
});

export const accessLoginSchema = z.object({
  code: z.string().trim().min(1).max(128),
});

// --- API Response Schemas ---

export const problemListQuerySchema = z.object({
  category: z.string().optional(),
  difficulty: z.enum(["easy", "medium", "hard"]).optional(),
});

// --- Harness Result Validation ---

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.null(),
    z.boolean(),
    z.number(),
    z.string(),
    z.array(jsonValueSchema),
    z.record(z.string(), jsonValueSchema),
  ]),
);

const harnessOkCaseSchema = z.object({
  index: z.number().int(),
  status: z.literal("ok"),
  elapsed_ms: z.number().optional(),
  got_json: jsonValueSchema,
  got_repr: z.string().nullish(),
});

const harnessUnserializableCaseSchema = z.object({
  index: z.number().int(),
  status: z.literal("unserializable"),
  elapsed_ms: z.number().optional(),
  got_repr: z.string(),
});

const harnessErrorCaseSchema = z.object({
  index: z.number().int(),
  status: z.literal("error"),
  elapsed_ms: z.number().optional(),
  error: z.string(),
  error_truncated: z.boolean().optional(),
});

export const harnessResultSchema = z.object({
  results: z.array(
    z.discriminatedUnion("status", [
      harnessOkCaseSchema,
      harnessUnserializableCaseSchema,
      harnessErrorCaseSchema,
    ]),
  ),
  userStdout: z.string(),
  metadata: z
    .object({
      userStdoutTruncated: z.boolean().optional(),
    })
    .optional(),
});
