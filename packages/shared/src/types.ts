import type { JoinRejectionCode, SupportedLanguage } from "./constants.js";
import type {
  Difficulty,
  ExecutionErrorType,
  ImportStatus,
  ProblemSource,
  RoomMode,
  UserRole,
} from "./enums.js";
import type { ExecutionStartedBy, ProblemLoadedPick } from "./validation.js";

// --- Problem Domain ---

export interface Problem {
  id: string;
  slug: string;
  title: string;
  difficulty: Difficulty;
  category: string;
  description: string;
  constraints: string[];
  solution: string | null;
  timeLimitMs: number;
  source: ProblemSource;
  sourceUrl: string | null;
  deletedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * A problem as it leaves the server: no solution text, only whether one is stored (R-21).
 * The text goes out only in `solution:revealed`.
 */
export type PublicProblem = Omit<Problem, "solution"> & { hasSolution: boolean };

export interface TestCase {
  id: string;
  problemId: string;
  input: Record<string, unknown>;
  expectedOutput: unknown;
  isVisible: boolean;
  orderIndex: number;
}

export interface BoilerplateTemplate {
  id: string;
  problemId: string;
  language: SupportedLanguage;
  template: string;
  methodName: string;
  parameterNames: string[];
}

export interface Hint {
  id: string;
  problemId: string;
  hintText: string;
  orderIndex: number;
}

// --- Room Domain ---

/**
 * Store version of the room commit an event came from. It rises with each commit, so clients
 * can drop older state. Absent from older servers and from events with no room commit behind them.
 */
export interface StateVersioned {
  stateVersion?: number;
}

export interface RoomUser {
  id: string;
  displayName: string;
  role: UserRole;
  connected: boolean;
}

export interface PendingHintRequest {
  requestedBy: string;
  requestedAt: string;
  requestId: string;
}

export interface CustomTestCase {
  input: Record<string, unknown>;
  expectedOutput: unknown;
}

export interface RoomState extends StateVersioned {
  roomCode: string;
  mode: RoomMode;
  maxUsers: number;
  users: RoomUser[];
  problemId: string | null;
  language: SupportedLanguage;
  hintsUsed: number;
  hintLimit: number;
  /**
   * The text of each hint delivered for the current problem, in delivery order. Absent from
   * older servers; clients then keep the list they have.
   */
  hintTexts?: string[];
  pendingHintRequest: PendingHintRequest | null;
  /** Relative to the server snapshot, absent with no request. */
  hintRequestExpiresInMs?: number;
  hintStreamActive: boolean;
  customTestCases: CustomTestCase[];
  submissionsUsed: number;
  submissionLimit: number;
  executionInProgress: boolean;
  // Milliseconds until the active run's claim goes stale, measured when sent. Absent with no run.
  executionStaleInMs?: number;
  /**
   * Who started the run in progress, and which action. Null with no run.
   * Absent from older servers; clients then treat it as null.
   */
  executionStartedBy?: ExecutionStartedBy;
  /** A problem switch couldn't reset the editor, so it still holds the old problem's code. */
  isEditorResetPending: boolean;
  /**
   * The interviewer showed the solution of the current problem. Absent from older servers;
   * clients then treat it as false.
   */
  isSolutionShown?: boolean;
  interviewerEnabled: boolean;
  /**
   * The interviewer is on, and its session ended on the room's current problem.
   * Absent from older servers; clients then treat it as false.
   */
  isInterviewerSessionEnded?: boolean;
  /** A scorecard is being made. Absent from older servers; clients then keep what they had. */
  isScorecardPending?: boolean;
  /**
   * The interview timer; see interviewTimerStateSchema. Absent from older servers; clients then
   * treat the timer as not started.
   */
  interviewStartedAt?: string | null;
  interviewEndedAt?: string | null;
  interviewTargetMinutes?: number | null;
  // Measured by the server when it sent the state.
  interviewElapsedMs?: number;
  createdAt: string;
  lastActivityAt: string;
}

// --- Execution Results ---

export interface CaseResult {
  index: number;
  passed: boolean;
  elapsedMs: number;
  got?: string;
  expected?: string;
  error?: string;
  isErrorTruncated?: boolean;
  input?: string;
  slow?: boolean;
}

export interface RunOutputMetadata {
  hasTruncatedUserStdout: boolean;
}

export interface RunResult {
  type: "run";
  passed: number;
  total: number;
  cases: CaseResult[];
  userStdout: string;
  output?: RunOutputMetadata;
}

export interface SubmitResult {
  type: "submit";
  passed: number;
  total: number;
  firstFailure: {
    index: number;
    input: string;
    got: string;
    expected: string;
    isErrorTruncated?: boolean;
  } | null;
}

export type ExecutionResult = RunResult | SubmitResult;

export type ExecutionResultPayload = ExecutionResult & StateVersioned;

export interface ExecutionError extends StateVersioned {
  errorType: ExecutionErrorType;
  message: string;
  // True when another run still holds the room. Absent means false.
  isRunStillActive?: boolean;
}

// --- Socket Event Payloads ---

export interface UserJoinPayload {
  displayName: string;
  reconnectToken?: string;
}

export interface UserJoinedPayload extends StateVersioned {
  userId: string;
  displayName: string;
  role: UserRole;
  mode: RoomMode;
  reconnectToken: string;
  yjsToken: string;
  // Whether problem import is on for this server. The client hides Import controls when off.
  isImportEnabled: boolean;
  /** Only sent to the joining socket. */
  hintConsentSeconds?: number;
  /**
   * True when the person took a new seat, false when a seated person came back with their
   * token. Only the copy sent to the others carries it. A missing value counts as false.
   */
  isArrival?: boolean;
}

export interface UserLeftPayload extends StateVersioned {
  userId: string;
}

export interface ProblemLoadedPayload extends StateVersioned, ProblemLoadedPick {
  problem: PublicProblem;
  visibleTestCases: TestCase[];
  boilerplate: string;
  parameterNames: string[];
  /**
   * The shown solution. Only a join's load carries it, and only when the interviewer showed
   * the solution of the loaded problem (R-21). A pick never carries it.
   */
  solution?: string;
}

export interface HintPendingPayload extends StateVersioned {
  expiresInMs: number;
  requestId: string;
  requestedBy: string;
  displayName: string;
  hintsUsed: number;
  hintLimit: number;
}

/** Sent with HINT_APPROVE and HINT_DENY, so an answer only applies to the request it saw. */
export interface HintResponsePayload {
  requestId: string;
}

export interface HintDonePayload extends StateVersioned {
  fullHint: string;
  hintsRemaining: number;
  /** The problem the hint is for. Older servers don't send it. */
  problemId?: string;
}

/** Sent to the requester. Older servers send no payload. */
export interface HintDeniedPayload extends StateVersioned {
  reason: "declined" | "expired";
}

export interface HintErrorPayload extends StateVersioned {
  message: string;
}

export interface TestCaseAddedPayload extends StateVersioned {
  testCase: CustomTestCase;
}

export interface ImportStatusPayload extends StateVersioned {
  status: ImportStatus;
  message?: string;
  retryAfterSeconds?: number;
}

export interface EventRejectedPayload {
  event: string;
  reason: string;
  retryAfterSeconds?: number;
  code?: JoinRejectionCode;
}

export interface YjsTokenRotatedPayload extends StateVersioned {
  yjsToken: string;
}

// --- AI Interviewer ---

export type InterviewerRole = "interviewer" | "user";

export type InterviewerTrigger =
  | "session_start"
  | "approach_reply"
  | "premature_coding"
  | "milestone"
  | "idle_stall"
  | "churn"
  | "execution_failed"
  | "user_message"
  | "solved";

export interface InterviewerMessage {
  id: string;
  role: InterviewerRole;
  text: string;
  timestamp: string;
  // Set by the server: the sender's display name, or the AI interviewer's name.
  authorName: string;
  // The room's problem when the message was sent.
  problemId: string;
  lineRef?: number;
  trigger?: InterviewerTrigger;
}

export interface InterviewerStatePayload extends StateVersioned {
  enabled: boolean;
  phase: "awaiting_approach" | "coding" | "wrapped";
  interventionsUsed: number;
  interventionLimit: number;
  transcript: InterviewerMessage[];
}

export interface InterviewerTogglePayload {
  enabled: boolean;
}

export interface InterviewerUserMessagePayload {
  text: string;
}

export interface ScorecardDimension {
  score: number;
  evidence: string[];
}

export interface ScorecardCorrectness {
  score: number;
  passed: number;
  total: number;
  runAttempts: number;
  submitAttempts: number;
  customTestsAdded: number;
}

export interface Scorecard {
  correctness: ScorecardCorrectness;
  complexity: ScorecardDimension;
  codeQuality: ScorecardDimension;
  edgeCases: ScorecardDimension;
  communication: ScorecardDimension;
  summary: string;
  strengths: string[];
  improvements: string[];
  problemTitle: string;
  problemCount?: number;
  durationMs: number;
  generatedAt: string;
}

/**
 * Sent to a joining socket only: the chat of the room's current AI session, its phase and the
 * last scorecard. Unlike `interviewer:state` and `scorecard:ready`, it opens nothing.
 */
export interface InterviewerHistoryPayload extends StateVersioned {
  phase: "awaiting_approach" | "coding" | "wrapped";
  transcript: InterviewerMessage[];
  lastScorecard: Scorecard | null;
}

// --- Status Page ---

export type CircuitStateName = "closed" | "open" | "half_open";

export interface StatusDependency {
  name: string;
  circuitState: CircuitStateName;
  available: boolean;
}

export interface StatusLatencySummary {
  p50: number;
  p95: number;
  p99: number;
  count: number;
}

export interface StatusSnapshot {
  timestamp: string;
  activeRooms: number;
  socketConnections: number;
  yjsConnections: number;
  /** Shared daily quota consumed since midnight UTC, including failed submissions. */
  executionsToday: number;
  executionLatency: StatusLatencySummary | null;
  heapUsedMB: number;
  rssMB: number;
  eventLoopLagMs: number;
}

export interface StatusHistoryBucket {
  bucketTs: string;
  activeRooms: number;
  socketConnections: number;
  executionsCompleted: number;
  executionLatencyP50: number | null;
  executionLatencyP95: number | null;
  heapUsedMB: number;
  eventLoopLagMs: number;
}

export interface StatusCounters {
  roomsCreatedToday: number;
  hintsDeliveredToday: number;
  interviewerInterventionsToday: number;
  scorecardsGeneratedToday: number;
  rateLimitRejectionsToday: number;
}

export interface StatusResponse {
  status: "ok" | "degraded";
  uptimeSeconds: number;
  version: string;
  startedAt: string;
  current: StatusSnapshot;
  dependencies: StatusDependency[];
  counters: StatusCounters;
  history: StatusHistoryBucket[];
}

// --- API Response Types ---

export interface ProblemListItem {
  id: string;
  slug: string;
  title: string;
  difficulty: Difficulty;
  category: string;
}

export interface ProblemDetail extends Problem {
  visibleTestCases: TestCase[];
  boilerplate: BoilerplateTemplate | null;
}

/** The body of `GET /api/problems/:id`: the detail without the solution text (R-21). */
export type PublicProblemDetail = Omit<ProblemDetail, "solution"> & { hasSolution: boolean };

export interface DependencyHealth {
  available: boolean;
  circuitState: "closed" | "open" | "half_open";
}

export interface ReliabilityStoreHealth {
  available: boolean;
  kind: "memory" | "redis";
  error?: string;
}

export interface HealthResponse {
  status: "ok" | "degraded";
  roomCount: number;
  dbConnected: boolean;
  shuttingDown?: boolean;
  reliabilityStore?: ReliabilityStoreHealth;
  yjsDocCount?: number;
  socketCount?: number;
  maxActiveRooms?: number;
  roomCapacityUsed?: number;
  operationLimiters?: Array<{
    name: string;
    active: number;
    queued: number;
    maxInFlight: number;
    maxQueue: number;
  }>;
  dailyUsage?: {
    judge0: number;
    imports: number;
    llm: number;
  };
  judge0?: DependencyHealth;
  groq?: DependencyHealth;
  heapUsedMB?: number;
  heapTotalMB?: number;
  rssMB?: number;
}

export interface RoomInfoResponse {
  exists: boolean;
  mode?: RoomMode;
  userCount?: number;
  maxUsers?: number;
  // Display name of the person who created the room. Absent or null when unknown.
  hostDisplayName?: string | null;
}

export interface AccessSessionResponse {
  authenticated: boolean;
  label?: string;
  expiresAt?: string;
}

export interface AccessInviteRecord {
  id: string;
  label: string;
  codeHash: string;
  codeLookupHash: string | null;
  maxSessions: number;
  expiresAt: Date | null;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
}

export interface AccessSessionRecord {
  id: string;
  inviteId: string;
  sessionTokenHash: string;
  expiresAt: Date;
  revokedAt: Date | null;
  inviteLabel: string;
  inviteExpiresAt: Date | null;
  inviteRevokedAt: Date | null;
}

export interface AccessStore {
  listUsableInvites(now: Date): Promise<AccessInviteRecord[]>;
  findUsableInviteByLookupHash(
    codeLookupHash: string,
    now: Date,
  ): Promise<AccessInviteRecord | null>;
  createSession(input: {
    inviteId: string;
    sessionTokenHash: string;
    expiresAt: Date;
    now: Date;
  }): Promise<AccessSessionRecord | null>;
  findSessionById(sessionId: string): Promise<AccessSessionRecord | null>;
  revokeSession(sessionId: string, now: Date): Promise<void>;
}
