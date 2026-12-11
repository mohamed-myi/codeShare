import type {
  BoilerplateTemplate,
  CustomTestCase,
  ExecutionResult,
  Problem,
  SupportedLanguage,
  TestCase,
} from "@codeshare/shared";
import { ExecutionErrorType, harnessResultSchema, SocketEvents } from "@codeshare/shared";
import type { Logger } from "pino";
import type { Server, Socket } from "socket.io";
import type * as Y from "yjs";
import { dependencyErrorLogFields } from "../lib/dependencyError.js";
import { type EmissionScope, emitExecutionError } from "../lib/errorEmitter.js";
import { handlerLogContext } from "../lib/handlerContext.js";
import { checkRateLimit, type RateLimitConsumer } from "../lib/ipRateLimiter.js";
import { getClientIp } from "../lib/ipUtils.js";
import { appMetrics } from "../lib/metrics/appMetrics.js";
import { isOperationLimitExceededError, type OperationLimiter } from "../lib/operationLimiter.js";
import { globalCounters } from "../lib/rateLimitCounters.js";
import { createStoreHandlerSession, type StoreHandlerSession } from "../lib/sessionFactory.js";
import type { Room } from "../models/Room.js";
import type { RoomStore } from "../models/RoomStore.js";
import { executionService, type HarnessCase } from "../services/ExecutionService.js";
import { findAgent } from "../services/interviewer/agentRegistry.js";

const MAX_STDERR_CHARS = 500;
const EXECUTION_UNAVAILABLE = "Code execution is unavailable right now. Try again shortly.";
const CLAIM_LOST = "Execution was cancelled because another run started.";
const PROBLEM_CHANGED = "The problem changed during the run. Run it again.";
const ROOM_NOT_FOUND = "Room not found.";
const EDITOR_RESET_PENDING =
  "The editor still holds the previous problem's code. Reset the editor before you run or submit.";

type ExecutionType = "run" | "submit";

interface Judge0Response {
  stdout: string | null;
  stderr: string | null;
  status: { id: number; description: string };
  time: string | null;
  memory: number | null;
}

interface ExecutionContext {
  io: Server;
  socket: Socket;
  logger: Logger;
  deps: ExecutionHandlerDeps;
  executionType: ExecutionType;
}

// `room` is the snapshot from before the claim. Read run inputs from the claim instead.
type ExecutionSession = StoreHandlerSession<ExecutionContext>;

/** Room state copied out of the mutator that took the claim. */
interface ClaimedExecution {
  claim: string;
  problemId: string;
  language: SupportedLanguage;
  customTestCases: CustomTestCase[];
}

type ClaimAttempt =
  | ({ ok: true } & ClaimedExecution)
  | { ok: false; reason: string; errorType: ExecutionErrorType };

type ExecutionOutcome =
  | { kind: "result"; result: ExecutionResult }
  | { kind: "error"; errorType: ExecutionErrorType; message: string; scope: EmissionScope };

interface LoadedExecutionResources {
  code: string;
  testCases: TestCase[];
  boilerplate: BoilerplateTemplate;
  problem: Problem;
}

interface ParsedHarnessResult {
  results: HarnessCase[];
  userStdout: string;
  metadata?: {
    userStdoutTruncated?: boolean;
  };
}

interface ExecutionProgress {
  submissionReserved: boolean;
}

interface FinishOptions {
  claim: string;
  problemId: string;
  submissionReserved: boolean;
}

/** What the final update found in the room. */
interface FinishCheck {
  isOwner: boolean;
  problemChanged: boolean;
  isOtherRunActive: boolean;
}

export interface ExecutionHandlerDeps {
  roomStore: RoomStore;
  loadDoc: (roomCode: string) => Promise<Y.Doc>;
  judge0Client: { submit(source: string, timeLimitMs: number): Promise<Judge0Response> };
  dailyLimit: number;
  maxCodeBytes: number;
  ipRateLimiter?: RateLimitConsumer;
  operationLimiter?: OperationLimiter;
  judge0ExecPerHour?: number;
  findVisible: (problemId: string) => Promise<TestCase[]>;
  findByProblemId: (problemId: string) => Promise<TestCase[]>;
  findBoilerplate: (problemId: string, language: string) => Promise<BoilerplateTemplate | null>;
  findProblem: (problemId: string) => Promise<Problem | null>;
}

function sanitizeStderr(stderr: string | null): string {
  if (!stderr) {
    return "Unknown error.";
  }

  const stripped = stderr.replace(
    /\/(?:usr|home|tmp|var|etc|opt|root|proc|sys|lib|run|snap|nix|srv|mnt|media|boot)\/[^\s:]*/g,
    "",
  );
  return stripped.length > MAX_STDERR_CHARS
    ? `${stripped.slice(0, MAX_STDERR_CHARS)}...`
    : stripped;
}

function errorOutcome(
  errorType: ExecutionErrorType,
  message: string,
  scope: EmissionScope = "room",
): ExecutionOutcome {
  return { kind: "error", errorType, message, scope };
}

function emitToRequester(
  session: ExecutionSession,
  errorType: ExecutionErrorType,
  message: string,
): void {
  emitExecutionError({ socket: session.socket }, errorType, message, "socket");
}

async function openExecutionSession(context: ExecutionContext): Promise<ExecutionSession | null> {
  try {
    return await createStoreHandlerSession({
      socket: context.socket,
      store: context.deps.roomStore,
      buildContext: () => context,
      validateRoom: (room) => room.problemId !== null,
    });
  } catch (err) {
    context.logger.error(
      {
        event: "execution_room_read_failed",
        err,
        ...handlerLogContext(context.socket.data.roomCode as string | undefined, context.socket),
        execution_type: context.executionType,
      },
      "Failed to read the room for an execution",
    );
    emitExecutionError(
      { socket: context.socket },
      ExecutionErrorType.API_ERROR,
      EXECUTION_UNAVAILABLE,
      "socket",
    );
    return null;
  }
}

async function checkIpExecutionLimit(session: ExecutionSession): Promise<boolean> {
  if (!session.deps.ipRateLimiter) {
    return true;
  }

  const clientIp = getClientIp(session.socket);
  const ipCheck = await checkRateLimit({
    limiter: session.deps.ipRateLimiter,
    bucket: "judge0-exec",
    key: clientIp,
    limit: session.deps.judge0ExecPerHour ?? 30,
    windowMs: 3_600_000,
    logger: session.logger,
    logContext: handlerLogContext(session.roomCode, session.socket),
  });
  if (!ipCheck) {
    emitToRequester(session, ExecutionErrorType.IP_LIMIT, EXECUTION_UNAVAILABLE);
    return false;
  }
  if (ipCheck.allowed) {
    return true;
  }

  session.logger.warn({
    event: "execution_rejected",
    ...handlerLogContext(session.roomCode, session.socket),
    execution_type: session.executionType,
    client_ip: clientIp,
    retry_after_seconds: ipCheck.retryAfterSeconds,
    reason: "ip_limit_reached",
  });
  emitToRequester(
    session,
    ExecutionErrorType.IP_LIMIT,
    `Too many executions. Try again in ${ipCheck.retryAfterSeconds}s.`,
  );
  return false;
}

/** Mutator: checks the room limits and takes the claim, reserving 1 submission. */
function claimExecution(room: Room): ClaimAttempt {
  if (room.isEditorResetPending) {
    return {
      ok: false,
      reason: EDITOR_RESET_PENDING,
      errorType: ExecutionErrorType.EDITOR_RESET_PENDING,
    };
  }
  const check = room.canExecute();
  if (!check.allowed || room.problemId === null) {
    return {
      ok: false,
      reason: check.reason ?? "Execution not allowed.",
      errorType: ExecutionErrorType.ROOM_LIMIT,
    };
  }

  return {
    ok: true,
    claim: room.startExecution(),
    problemId: room.problemId,
    language: room.language,
    customTestCases: structuredClone(room.customTestCases),
  };
}

function rejectWhileResetPending(session: ExecutionSession): void {
  session.logger.info({
    event: "execution_rejected",
    ...handlerLogContext(session.roomCode, session.socket),
    execution_type: session.executionType,
    reason: "editor_reset_pending",
  });
  emitToRequester(session, ExecutionErrorType.EDITOR_RESET_PENDING, EDITOR_RESET_PENDING);
}

async function takeClaim(session: ExecutionSession): Promise<ClaimedExecution | null> {
  let attempt: ClaimAttempt | undefined;
  try {
    attempt = await session.updateRoom(claimExecution);
  } catch (err) {
    session.logger.error(
      {
        event: "execution_claim_failed",
        err,
        ...handlerLogContext(session.roomCode, session.socket),
        execution_type: session.executionType,
      },
      "Failed to claim the room for an execution",
    );
    emitToRequester(session, ExecutionErrorType.API_ERROR, EXECUTION_UNAVAILABLE);
    return null;
  }

  if (!attempt) {
    emitToRequester(session, ExecutionErrorType.API_ERROR, ROOM_NOT_FOUND);
    return null;
  }
  if (!attempt.ok) {
    session.logger.info({
      event: "execution_rejected",
      ...handlerLogContext(session.roomCode, session.socket),
      execution_type: session.executionType,
      reason: attempt.reason,
    });
    emitToRequester(session, attempt.errorType, attempt.reason);
    return null;
  }

  const { ok: _ok, ...claimed } = attempt;
  return claimed;
}

async function readCurrentCode(session: ExecutionSession): Promise<string> {
  return (await session.deps.loadDoc(session.roomCode)).getText("monaco").toString();
}

function codeSizeOutcome(session: ExecutionSession, code: string): ExecutionOutcome | null {
  const codeSizeBytes = Buffer.byteLength(code, "utf8");
  if (codeSizeBytes <= session.deps.maxCodeBytes) {
    return null;
  }

  session.logger.warn({
    event: "execution_rejected",
    ...handlerLogContext(session.roomCode, session.socket),
    execution_type: session.executionType,
    code_size_bytes: codeSizeBytes,
    max_code_bytes: session.deps.maxCodeBytes,
    reason: "code_too_large",
  });
  return errorOutcome(
    ExecutionErrorType.API_ERROR,
    `Code size limit exceeded (${session.deps.maxCodeBytes} bytes).`,
  );
}

async function loadTestCases(
  session: ExecutionSession,
  claimed: ClaimedExecution,
): Promise<TestCase[]> {
  if (session.executionType === "submit") {
    return session.deps.findByProblemId(claimed.problemId);
  }

  const visible = await session.deps.findVisible(claimed.problemId);
  return [
    ...visible,
    ...claimed.customTestCases.map((testCase, index) => ({
      id: `custom-${index}`,
      problemId: claimed.problemId,
      input: testCase.input,
      expectedOutput: testCase.expectedOutput,
      isVisible: true,
      orderIndex: visible.length + index,
    })),
  ];
}

async function loadExecutionResources(
  session: ExecutionSession,
  claimed: ClaimedExecution,
): Promise<LoadedExecutionResources | ExecutionOutcome> {
  const code = await readCurrentCode(session);
  const tooLarge = codeSizeOutcome(session, code);
  if (tooLarge) {
    return tooLarge;
  }

  const [testCases, boilerplate, problem] = await Promise.all([
    loadTestCases(session, claimed),
    session.deps.findBoilerplate(claimed.problemId, claimed.language),
    session.deps.findProblem(claimed.problemId),
  ]);

  if (!boilerplate || !problem) {
    session.logger.error({
      event: "execution_configuration_missing",
      ...handlerLogContext(session.roomCode, session.socket),
      execution_type: session.executionType,
      problem_id: claimed.problemId,
    });
    return errorOutcome(ExecutionErrorType.API_ERROR, "Problem configuration not found.");
  }

  return { code, testCases, boilerplate, problem };
}

async function reserveSubmission(session: ExecutionSession): Promise<boolean> {
  if (await globalCounters.reserveSubmission(session.deps.dailyLimit)) {
    return true;
  }

  session.logger.warn({
    event: "execution_rejected",
    ...handlerLogContext(session.roomCode, session.socket),
    execution_type: session.executionType,
    daily_limit: session.deps.dailyLimit,
    reason: "global_limit_reached",
  });
  return false;
}

function judge0StatusOutcome(response: Judge0Response): ExecutionOutcome | null {
  const statusId = response.status.id;
  if (statusId === 6) {
    return errorOutcome(ExecutionErrorType.COMPILATION_ERROR, sanitizeStderr(response.stderr));
  }
  if (statusId === 5) {
    return errorOutcome(ExecutionErrorType.TIMEOUT, "Time limit exceeded.");
  }
  if (statusId >= 7) {
    return errorOutcome(ExecutionErrorType.RUNTIME_ERROR, sanitizeStderr(response.stderr));
  }
  return null;
}

function buildResult(
  session: ExecutionSession,
  parsed: ParsedHarnessResult,
  testCases: TestCase[],
): ExecutionResult | null {
  if (session.executionType === "run") {
    return executionService.buildRunResult(
      parsed.results,
      parsed.userStdout,
      testCases,
      parsed.metadata,
    );
  }
  return executionService.buildSubmitResult(parsed.results, testCases);
}

function acceptedResultOutcome(
  session: ExecutionSession,
  response: Judge0Response,
  testCases: TestCase[],
  nonce: string,
): ExecutionOutcome {
  const stdout = response.stdout ?? "";
  const harnessModuleError = executionService.parseHarnessModuleError(stdout, nonce);
  if (harnessModuleError) {
    return errorOutcome(harnessModuleError.errorType, sanitizeStderr(harnessModuleError.error));
  }

  const parsed = executionService.parseResult(stdout, nonce);
  if (!parsed.ok) {
    return parsed.reason === "payload_too_large"
      ? errorOutcome(ExecutionErrorType.OUTPUT_LIMIT, "Execution output exceeded the allowed size.")
      : errorOutcome(ExecutionErrorType.PARSE_ERROR, "Could not parse execution results.");
  }

  const validated = harnessResultSchema.safeParse(parsed.data);
  const result = validated.success ? buildResult(session, validated.data, testCases) : null;
  if (!result) {
    return errorOutcome(ExecutionErrorType.PARSE_ERROR, "Execution results failed validation.");
  }
  return { kind: "result", result };
}

async function submitExecution(
  session: ExecutionSession,
  resources: LoadedExecutionResources,
): Promise<ExecutionOutcome> {
  const nonce = executionService.generateNonce();
  const harness = executionService.buildHarness(
    resources.code,
    resources.testCases,
    resources.boilerplate.methodName,
    nonce,
  );

  const judge0Start = Date.now();
  const response = await session.deps.judge0Client.submit(harness, resources.problem.timeLimitMs);
  const durationMs = Date.now() - judge0Start;
  appMetrics.executionLatencyMs.record(durationMs);
  session.logger.info(
    {
      event: "execution_dependency_completed",
      ...handlerLogContext(session.roomCode, session.socket),
      execution_type: session.executionType,
      dependency: "judge0",
      duration_ms: durationMs,
      status_id: response.status.id,
    },
    "Judge0 submission completed",
  );

  return (
    judge0StatusOutcome(response) ??
    acceptedResultOutcome(session, response, resources.testCases, nonce)
  );
}

// The stale clock restarts here, so time spent queued can't expire a live claim.
async function renewClaimAtJudge0Slot(
  session: ExecutionSession,
  claim: string,
): Promise<ExecutionOutcome | null> {
  let renewed: boolean | undefined;
  try {
    renewed = await session.updateRoom((room) => room.renewExecutionClaim(claim));
  } catch (err) {
    session.logger.error(
      {
        event: "execution_claim_renew_failed",
        err,
        ...handlerLogContext(session.roomCode, session.socket),
        execution_type: session.executionType,
      },
      "Failed to renew the execution claim",
    );
    // EXECUTION_STARTED already went to the room.
    return errorOutcome(ExecutionErrorType.API_ERROR, EXECUTION_UNAVAILABLE);
  }
  if (renewed === true) {
    return null;
  }

  const isRoomGone = renewed === undefined;
  session.logger.warn({
    event: "execution_rejected",
    ...handlerLogContext(session.roomCode, session.socket),
    execution_type: session.executionType,
    reason: isRoomGone ? "room_not_found" : "claim_lost",
  });
  return errorOutcome(
    ExecutionErrorType.API_ERROR,
    isRoomGone ? ROOM_NOT_FOUND : CLAIM_LOST,
    "socket",
  );
}

async function runAtJudge0Slot(
  session: ExecutionSession,
  claim: string,
  resources: LoadedExecutionResources,
  progress: ExecutionProgress,
): Promise<ExecutionOutcome> {
  const lost = await renewClaimAtJudge0Slot(session, claim);
  if (lost) {
    return lost;
  }
  if (!(await reserveSubmission(session))) {
    return errorOutcome(
      ExecutionErrorType.GLOBAL_LIMIT,
      "Daily execution limit reached. Please try again tomorrow.",
    );
  }
  progress.submissionReserved = true;
  return submitExecution(session, resources);
}

function failureOutcome(session: ExecutionSession, err: unknown): ExecutionOutcome {
  appMetrics.executionsFailed.inc();
  if (isOperationLimitExceededError(err)) {
    session.logger.warn({
      event: "execution_rejected",
      ...handlerLogContext(session.roomCode, session.socket),
      execution_type: session.executionType,
      operation: err.operation,
      retry_after_seconds: err.retryAfterSeconds,
      reason: "server_capacity_reached",
    });
    return errorOutcome(
      ExecutionErrorType.API_ERROR,
      `Execution service is busy. Try again in ${err.retryAfterSeconds}s.`,
    );
  }

  const errorType =
    err instanceof DOMException && err.name === "AbortError"
      ? ExecutionErrorType.API_TIMEOUT
      : ExecutionErrorType.API_ERROR;
  session.logger.error(
    {
      event: "execution_failed",
      err,
      ...handlerLogContext(session.roomCode, session.socket),
      execution_type: session.executionType,
      execution_error_type: errorType,
      ...dependencyErrorLogFields(err),
    },
    "Execution failed",
  );
  return errorOutcome(errorType, err instanceof Error ? err.message : "Execution failed.");
}

/** Runs the claimed execution with no room held. Never throws. */
async function runClaimedExecution(
  session: ExecutionSession,
  claimed: ClaimedExecution,
  progress: ExecutionProgress,
): Promise<ExecutionOutcome> {
  try {
    const resources = await loadExecutionResources(session, claimed);
    if ("kind" in resources) {
      return resources;
    }
    return await runJudge0Operation(session, () =>
      runAtJudge0Slot(session, claimed.claim, resources, progress),
    );
  } catch (err) {
    return failureOutcome(session, err);
  }
}

/** Mutator: clears the claim for its owner. A run that lost its claim changes nothing. */
function finishClaim(room: Room, options: FinishOptions): FinishCheck {
  const isOwner = room.finishExecution(options.claim, {
    refundSubmission: !options.submissionReserved,
  });
  if (isOwner) {
    room.lastActivityAt = new Date();
  }
  return {
    isOwner,
    problemChanged: room.problemId !== options.problemId,
    isOtherRunActive: room.isExecutionActive(),
  };
}

/** Returns null when the room is gone or the store failed. */
async function releaseClaim(
  session: ExecutionSession,
  options: FinishOptions,
): Promise<FinishCheck | null> {
  const logContext = {
    ...handlerLogContext(session.roomCode, session.socket),
    execution_type: session.executionType,
    submission_reserved: options.submissionReserved,
  };
  try {
    const check = await session.updateRoom((room) => finishClaim(room, options));
    if (check?.isOwner === false) {
      session.logger.warn({
        event: "execution_claim_lost",
        ...logContext,
        problem_changed: check.problemChanged,
      });
    }
    return check ?? null;
  } catch (err) {
    // The claim expires once it goes stale.
    session.logger.error(
      { event: "execution_finish_failed", err, ...logContext },
      "Failed to release the execution claim",
    );
    return null;
  }
}

/** A run that lost its claim must not show its result as the room's current one. */
function lostClaimOutcome(outcome: ExecutionOutcome, check: FinishCheck): ExecutionOutcome {
  // A newer active run unlocks the room when it ends.
  const scope: EmissionScope = check.isOtherRunActive ? "socket" : "room";
  if (outcome.kind === "error") {
    return { ...outcome, scope };
  }
  return errorOutcome(
    ExecutionErrorType.API_ERROR,
    check.problemChanged ? PROBLEM_CHANGED : CLAIM_LOST,
    scope,
  );
}

function deliverOutcome(session: ExecutionSession, outcome: ExecutionOutcome): void {
  if (outcome.kind === "error") {
    emitExecutionError(
      { io: session.io, socket: session.socket, roomCode: session.roomCode },
      outcome.errorType,
      outcome.message,
      outcome.scope,
    );
    return;
  }

  session.io.to(session.roomCode).emit(SocketEvents.EXECUTION_RESULT, outcome.result);
  appMetrics.executionsCompleted.inc();
  findAgent(session.roomCode)?.handleExecutionResult(outcome.result);
}

async function handleExecution(session: ExecutionSession): Promise<void> {
  // Fails fast on the snapshot, before an IP token is spent. The claim checks it again.
  if (session.room.isEditorResetPending) {
    rejectWhileResetPending(session);
    return;
  }
  if (!(await checkIpExecutionLimit(session))) {
    return;
  }
  const claimed = await takeClaim(session);
  if (!claimed) {
    return;
  }

  appMetrics.executionsStarted.inc();
  session.io.to(session.roomCode).emit(SocketEvents.EXECUTION_STARTED, {
    executionType: session.executionType,
  });

  const progress: ExecutionProgress = { submissionReserved: false };
  const outcome = await runClaimedExecution(session, claimed, progress);
  const finished = await releaseClaim(session, {
    claim: claimed.claim,
    problemId: claimed.problemId,
    submissionReserved: progress.submissionReserved,
  });
  deliverOutcome(
    session,
    finished?.isOwner === false ? lostClaimOutcome(outcome, finished) : outcome,
  );
}

async function runJudge0Operation(
  session: ExecutionSession,
  operation: () => Promise<ExecutionOutcome>,
): Promise<ExecutionOutcome> {
  if (!session.deps.operationLimiter) {
    return operation();
  }
  return session.deps.operationLimiter.run(operation);
}

export function registerExecutionHandler(
  io: Server,
  socket: Socket,
  logger: Logger,
  deps: ExecutionHandlerDeps,
): void {
  const registerHandler = (executionType: ExecutionType) => async () => {
    const session = await openExecutionSession({ io, socket, logger, deps, executionType });
    if (!session) {
      return;
    }

    await handleExecution(session);
  };

  socket.on(SocketEvents.CODE_RUN, registerHandler("run"));
  socket.on(SocketEvents.CODE_SUBMIT, registerHandler("submit"));
}
