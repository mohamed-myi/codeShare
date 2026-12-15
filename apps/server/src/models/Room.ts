import crypto from "node:crypto";
import type {
  CustomTestCase,
  ExecutionStartedBy,
  PendingHintRequest,
  RoomMode,
  RoomUser,
  SupportedLanguage,
  UserRole,
} from "@codeshare/shared";
import { ROOM_LIMITS, TIMEOUTS } from "@codeshare/shared";
import { generateReconnectToken } from "../lib/reconnectToken.js";
import type { VersionedRoomState } from "../lib/stateVersion.js";
import { executionStaleInField } from "./executionClaims.js";
import {
  restoreRoomState,
  type SerializedRoom,
  serializedRoomSchema,
  serializeRoom,
  type UnknownRoomFields,
  unknownFieldsOf,
} from "./roomSerialization.js";

export type { SerializedRoom } from "./roomSerialization.js";

// Added to a provider timeout before a lock flag counts as stale.
export const STALE_LOCK_MARGIN_MS = 15_000;
const DEFAULT_EXECUTION_STALE_MS = TIMEOUTS.JUDGE0_REQUEST_MS + STALE_LOCK_MARGIN_MS;
// 15s is the default Groq request timeout.
const DEFAULT_HINT_STREAM_STALE_MS = 15_000 + STALE_LOCK_MARGIN_MS;
// 20s is the default OpenAI request timeout.
export const SCORECARD_STALE_MS = 20_000 + STALE_LOCK_MARGIN_MS;

/** A scorecard being made, from the reservation of its slot until the room hears the outcome. */
export interface PendingScorecard {
  // Per attempt, since a takeover keeps the session id.
  id: string;
  trigger: "solved" | "session_end";
  startedAt: number;
}

export type HintBlockReason =
  | "problem_changed"
  | "hint_streaming_in_progress"
  | "hint_limit_reached"
  | "hint_already_delivered"
  | "room_llm_limit_reached";

export type HintStreamStart = { ok: true; claim: string } | { ok: false; reason: HintBlockReason };

export interface HintStreamStartOptions {
  problemId: string;
  hintIndex: number;
  llmCallLimit: number;
  claim: string;
}

/** Server copy of a pending request. expiresAt stays off the sync payload. */
export interface PendingHintRequestState extends PendingHintRequest {
  expiresAt: string;
}

interface RoomUserInternal extends RoomUser {
  reconnectToken: string;
  socketId: string | null;
  // Epoch ms of the last disconnect. Null while connected.
  disconnectedAt: number | null;
  // The token the last reconnect replaced, in case the reply with the new one was lost.
  // Works once, while the user is disconnected, for a short time after the rotation.
  previousReconnectToken: string | null;
  // Epoch ms of that rotation.
  previousTokenRotatedAt: number | null;
  // Instance that holds the user's socket. Null when unknown or disconnected.
  connectedInstanceId: string | null;
  // The user pressed Leave room, and the others were told. Cleared when they come back.
  hasLeft: boolean;
}

/** Per-room values given when the room is created. */
export interface CreateRoomOptions {
  hostDisplayName?: string;
}

export interface RoomOptions {
  submissionLimit?: number;
  importLimit?: number;
  customTestCaseLimit?: number;
  gracePeriodMs?: number;
  executionStaleMs?: number;
  hintStreamStaleMs?: number;
}

export class Room {
  readonly roomCode: string;
  readonly mode: RoomMode;
  readonly maxUsers = ROOM_LIMITS.MAX_USERS;

  // Bumped by the room store on each update, for compare-and-set.
  version = 0;
  users: RoomUserInternal[] = [];
  problemId: string | null = null;
  language: SupportedLanguage = "python";
  hintsUsed = 0;
  hintLimit = 0;
  pendingHintRequest: PendingHintRequestState | null = null;
  // Keyed by user id, so a user's hint cooldown holds across sockets.
  lastHintRequestAt: Record<string, number> = {};
  customTestCases: CustomTestCase[] = [];
  hintHistory: string[] = [];
  // The problem whose solution the interviewer showed. An id, not a flag, so a value written
  // back by an older release can't show for another problem. A switch clears it.
  solutionShownProblemId: string | null = null;
  submissionsUsed = 0;
  submissionLimit: number;
  executionInProgress = false;
  executionStartedAt: Date | null = null;
  // Token of the current owner. A late owner with an older token can't clear the flag.
  executionClaim: string | null = null;
  // Who took the current claim, and for which action. Cleared with the claim.
  executionStartedBy: ExecutionStartedBy = null;
  // A switch couldn't reset the editor, so it still holds the old problem's code.
  isEditorResetPending = false;
  hintStreaming = false;
  hintStreamStartedAt: Date | null = null;
  hintStreamClaim: string | null = null;
  interviewerEnabled = false;
  // Kept on the room so toggling the interviewer or switching problems can't reset spend caps.
  interviewerInterventionsUsed = 0;
  interviewerLastInterventionAt: number | null = null;
  interviewerScorecardsUsed = 0;
  // The running interviewer session. Null when it is off or its last session ended.
  interviewerSessionId: string | null = null;
  // The problem of the last session that ended: a new session starts only on another problem,
  // and takes that session's transcript.
  interviewerEndedProblemId: string | null = null;
  interviewerPendingScorecard: PendingScorecard | null = null;
  // The interview timer: set by the first pick in an interview room, and by End interview.
  interviewStartedAt: Date | null = null;
  interviewEndedAt: Date | null = null;
  interviewTargetMinutes: number | null = null;
  // Display name of the person who created the room, for the room info response.
  hostDisplayName: string | null = null;
  llmCallsUsed = 0;
  importsUsed = 0;
  importLimit: number;
  customTestCaseLimit: number;
  gracePeriodMs: number;
  executionStaleMs: number;
  hintStreamStaleMs: number;
  private _yjsToken: string;
  // Fields from a newer release, written back unchanged. Not an own key, so not room state.
  #unknownFields: UnknownRoomFields | undefined;
  createdAt: Date;
  lastActivityAt: Date;

  constructor(roomCode: string, mode: RoomMode, options: RoomOptions = {}) {
    this.roomCode = roomCode;
    this.mode = mode;
    this.submissionLimit = options.submissionLimit ?? ROOM_LIMITS.MAX_SUBMISSIONS;
    this.importLimit = options.importLimit ?? ROOM_LIMITS.MAX_IMPORTS;
    this.customTestCaseLimit = options.customTestCaseLimit ?? ROOM_LIMITS.MAX_CUSTOM_TEST_CASES;
    this.gracePeriodMs = options.gracePeriodMs ?? 5 * 60 * 1000;
    this.executionStaleMs = options.executionStaleMs ?? DEFAULT_EXECUTION_STALE_MS;
    this.hintStreamStaleMs = options.hintStreamStaleMs ?? DEFAULT_HINT_STREAM_STALE_MS;
    this._yjsToken = crypto.randomBytes(16).toString("hex");
    this.createdAt = new Date();
    this.lastActivityAt = new Date();
  }

  get yjsToken(): string {
    return this._yjsToken;
  }

  rotateYjsToken(): string {
    this._yjsToken = crypto.randomBytes(16).toString("hex");
    return this._yjsToken;
  }

  addUser(displayName: string, role: UserRole, socketId: string): RoomUserInternal {
    const user: RoomUserInternal = {
      id: crypto.randomUUID(),
      displayName,
      role,
      connected: true,
      reconnectToken: generateReconnectToken(),
      socketId,
      disconnectedAt: null,
      previousReconnectToken: null,
      previousTokenRotatedAt: null,
      connectedInstanceId: null,
      hasLeft: false,
    };
    this.users.push(user);
    this.lastActivityAt = new Date();
    return user;
  }

  removeUser(userId: string): void {
    this.users = this.users.filter((u) => u.id !== userId);
  }

  reconnectUser(userId: string, socketId: string): RoomUserInternal | null {
    const user = this.users.find((u) => u.id === userId);
    if (!user) return null;
    user.connected = true;
    user.socketId = socketId;
    user.disconnectedAt = null;
    user.connectedInstanceId = null;
    user.hasLeft = false;
    user.reconnectToken = generateReconnectToken();
    this.lastActivityAt = new Date();
    return user;
  }

  /** Records the instance that holds the user's socket. False when the user isn't here. */
  bindUserInstance(userId: string, instanceId: string): boolean {
    const user = this.users.find((u) => u.id === userId);
    if (!user) return false;
    user.connectedInstanceId = instanceId;
    return true;
  }

  findBySocketId(socketId: string): RoomUserInternal | null {
    return this.users.find((user) => user.socketId === socketId && user.connected) ?? null;
  }

  findByReconnectToken(token: string): RoomUserInternal | null {
    return (
      this.users.find((u) => {
        if (u.connected) return false;
        try {
          return crypto.timingSafeEqual(
            Buffer.from(u.reconnectToken, "hex"),
            Buffer.from(token, "hex"),
          );
        } catch {
          return false;
        }
      }) ?? null
    );
  }

  /** Takes the execution flag and reserves 1 submission. Returns the claim token. */
  startExecution(startedBy: ExecutionStartedBy = null): string {
    const claim = crypto.randomUUID();
    this.executionInProgress = true;
    this.executionStartedAt = new Date();
    this.executionClaim = claim;
    this.executionStartedBy = startedBy;
    this.submissionsUsed += 1;
    return claim;
  }

  /** True while `claim` holds the flag and hasn't gone stale. A stale claim is lost. */
  private ownsExecution(claim: string): boolean {
    return this.executionClaim === claim && this.isExecutionActive();
  }

  /** Restarts the stale clock. Returns false when another run took the flag or it went stale. */
  renewExecutionClaim(claim: string): boolean {
    if (!this.ownsExecution(claim)) return false;
    this.executionStartedAt = new Date();
    return true;
  }

  /** Clears the flag only for its current owner. Returns false when the claim was lost. */
  finishExecution(claim: string, options: { refundSubmission?: boolean } = {}): boolean {
    if (!this.ownsExecution(claim)) return false;
    this.executionInProgress = false;
    this.executionStartedAt = null;
    this.executionClaim = null;
    this.executionStartedBy = null;
    if (options.refundSubmission) {
      this.submissionsUsed = Math.max(0, this.submissionsUsed - 1);
    }
    return true;
  }

  /**
   * Checks the limits and takes the hint stream flag in one step, reserving 1 hint and 1 LLM
   * call. A stale flag can be taken over, a fresh one can't. problemId and hintIndex are where
   * the request started. The caller makes the claim, so a re-run mutator keeps the same token.
   */
  startHintStream(options: HintStreamStartOptions): HintStreamStart {
    const reason =
      this.hintBlockReason(options.problemId) ??
      (this.llmCallsUsed >= options.llmCallLimit ? "room_llm_limit_reached" : null) ??
      (this.hintsUsed !== options.hintIndex ? "hint_already_delivered" : null);
    if (reason) return { ok: false, reason };

    this.hintStreaming = true;
    this.hintStreamStartedAt = new Date();
    this.hintStreamClaim = options.claim;
    this.hintsUsed += 1;
    this.llmCallsUsed += 1;
    return { ok: true, claim: options.claim };
  }

  /** Checks the limits and records a stored hint in one step. hintIndex is the lookup index. */
  recordStoredHint(options: {
    problemId: string;
    hintIndex: number;
    hintText: string;
  }): { ok: true } | { ok: false; reason: HintBlockReason } {
    const reason =
      this.hintBlockReason(options.problemId) ??
      (this.hintsUsed !== options.hintIndex ? "hint_already_delivered" : null);
    if (reason) return { ok: false, reason };

    this.hintsUsed += 1;
    this.hintHistory.push(options.hintText);
    return { ok: true };
  }

  private hintBlockReason(problemId: string): HintBlockReason | null {
    if (this.problemId !== problemId) return "problem_changed";
    if (this.isHintStreamActive()) return "hint_streaming_in_progress";
    if (this.hintsUsed >= this.hintLimit) return "hint_limit_reached";
    return null;
  }

  /**
   * Clears the flag only for its current owner, then refunds the reservation or records the
   * delivered hint. Returns false when the claim was lost.
   */
  finishHintStream(
    claim: string,
    options: { refundUsage?: boolean; deliveredHint?: string } = {},
  ): boolean {
    if (this.hintStreamClaim !== claim) return false;
    this.hintStreaming = false;
    this.hintStreamStartedAt = null;
    this.hintStreamClaim = null;
    if (options.refundUsage) {
      this.hintsUsed = Math.max(0, this.hintsUsed - 1);
      this.llmCallsUsed = Math.max(0, this.llmCallsUsed - 1);
    }
    if (options.deliveredHint !== undefined) {
      this.hintHistory.push(options.deliveredHint);
    }
    return true;
  }

  hintsRemaining(): number {
    return Math.max(0, this.hintLimit - this.hintsUsed);
  }

  isExecutionActive(): boolean {
    return this.executionInProgress && !isStale(this.executionStartedAt, this.executionStaleMs);
  }

  /** Epoch ms when the active run's claim goes stale. Null with no active run or no start time. */
  executionStaleAtMs(): number | null {
    if (!this.isExecutionActive() || this.executionStartedAt === null) return null;
    return this.executionStartedAt.getTime() + this.executionStaleMs;
  }

  isHintStreamActive(): boolean {
    return this.hintStreaming && !isStale(this.hintStreamStartedAt, this.hintStreamStaleMs);
  }

  /** `isRunActive` marks a refusal because another run in the room is active. */
  canExecute(): { allowed: boolean; reason?: string; isRunActive?: boolean } {
    if (!this.problemId) {
      return { allowed: false, reason: "Select a problem before running code." };
    }
    if (this.isExecutionActive()) {
      return { allowed: false, reason: this.runActiveReason(), isRunActive: true };
    }
    if (this.submissionsUsed >= this.submissionLimit) {
      return {
        allowed: false,
        reason: `Session execution limit reached (${this.submissionLimit}/${this.submissionLimit}).`,
      };
    }
    return { allowed: true };
  }

  /** Names the person who started the active run, when the room knows them. */
  private runActiveReason(): string {
    const starter = this.executionStartedBy;
    if (!starter) {
      return "Execution already in progress.";
    }
    return starter.executionType === "submit"
      ? `${starter.displayName} is already submitting the code.`
      : `${starter.displayName} is already running the code.`;
  }

  canSwitchProblem(): { allowed: boolean; reason?: string } {
    if (this.isExecutionActive()) {
      return { allowed: false, reason: "Cannot switch problems while code is running." };
    }
    if (this.isHintStreamActive()) {
      return { allowed: false, reason: "Cannot switch problems while a hint is being delivered." };
    }
    return { allowed: true };
  }

  switchProblem(problemId: string, hintLimit: number): void {
    this.problemId = problemId;
    this.hintLimit = hintLimit;
    this.hintsUsed = 0;
    this.hintHistory = [];
    this.solutionShownProblemId = null;
    this.pendingHintRequest = null;
    this.customTestCases = [];
    // Callers check canSwitchProblem() in the same mutator, so any claim here is stale.
    // Its late finish must not touch the new problem's state.
    this.hintStreaming = false;
    this.hintStreamStartedAt = null;
    this.hintStreamClaim = null;
    this.executionInProgress = false;
    this.executionStartedAt = null;
    this.executionClaim = null;
    this.executionStartedBy = null;
    // The caller resets the editor next, and marks it again if that fails.
    this.isEditorResetPending = false;
    this.lastActivityAt = new Date();
    // The first pick starts the interview timer. Later picks keep it running.
    if (this.mode === "interview" && this.interviewStartedAt === null) {
      this.interviewStartedAt = new Date();
    }
  }

  /** The interview timer has started and not ended. */
  isInterviewRunning(): boolean {
    return this.interviewStartedAt !== null && this.interviewEndedAt === null;
  }

  /** Stops the interview timer. False when it hasn't started or has already ended. */
  endInterview(): boolean {
    if (!this.isInterviewRunning()) return false;
    this.interviewEndedAt = new Date();
    return true;
  }

  /** Milliseconds the interview has run, measured now, or frozen at its end. */
  interviewElapsedMs(now = Date.now()): number {
    if (this.interviewStartedAt === null) return 0;
    const end = this.interviewEndedAt?.getTime() ?? now;
    return Math.max(0, end - this.interviewStartedAt.getTime());
  }

  /** The interviewer showed the solution of the current problem. */
  isSolutionShown(): boolean {
    return this.problemId !== null && this.solutionShownProblemId === this.problemId;
  }

  /**
   * Records the reveal for `problemId`. "changed" when it is no longer the current problem,
   * "already" when its solution was shown before, so the caller answers only the requester.
   */
  showSolution(problemId: string): "shown" | "already" | "changed" {
    if (this.problemId !== problemId) return "changed";
    if (this.isSolutionShown()) return "already";
    this.solutionShownProblemId = problemId;
    return "shown";
  }

  isFull(): boolean {
    return this.users.length >= this.maxUsers;
  }

  /** Stale-aware, so a flag left by a lost runner doesn't keep joining clients waiting. */
  pendingScorecard(now = Date.now()): PendingScorecard | null {
    const pending = this.interviewerPendingScorecard;
    return pending && now - pending.startedAt <= SCORECARD_STALE_MS ? pending : null;
  }

  /**
   * The interviewer is on, and its session ended on the current problem or with none picked.
   * After the end of an interview no new session starts, so a closed session stays ended.
   */
  isInterviewerSessionEnded(): boolean {
    return (
      this.interviewerEnabled &&
      this.interviewerSessionId === null &&
      (this.problemId === null ||
        this.problemId === this.interviewerEndedProblemId ||
        (this.mode === "interview" && this.interviewEndedAt !== null))
    );
  }

  connectedUserCount(): number {
    return this.users.filter((u) => u.connected).length;
  }

  occupiedUserCount(): number {
    return this.users.length;
  }

  /** A duration keeps clock skew between the server and the browser out of the countdown. */
  hintRequestExpiresInMs(now: number): number {
    return this.pendingHintRequest
      ? Math.max(0, Date.parse(this.pendingHintRequest.expiresAt) - now)
      : 0;
  }

  toSyncPayload(): VersionedRoomState {
    return {
      roomCode: this.roomCode,
      mode: this.mode,
      maxUsers: this.maxUsers,
      users: this.users.map(
        ({
          reconnectToken: _rt,
          socketId: _sid,
          disconnectedAt: _da,
          previousReconnectToken: _prt,
          previousTokenRotatedAt: _ptr,
          connectedInstanceId: _iid,
          hasLeft: _hl,
          ...u
        }) => u,
      ),
      problemId: this.problemId,
      language: this.language,
      hintsUsed: this.hintsUsed,
      hintLimit: this.hintLimit,
      hintTexts: [...this.hintHistory],
      ...(this.pendingHintRequest
        ? { hintRequestExpiresInMs: this.hintRequestExpiresInMs(Date.now()) }
        : {}),
      pendingHintRequest: this.pendingHintRequest && {
        requestedBy: this.pendingHintRequest.requestedBy,
        requestedAt: this.pendingHintRequest.requestedAt,
        requestId: this.pendingHintRequest.requestId,
      },
      hintStreamActive: this.isHintStreamActive(),
      customTestCases: this.customTestCases,
      submissionsUsed: this.submissionsUsed,
      submissionLimit: this.submissionLimit,
      // Stale-aware, so a flag left by a failed release doesn't lock clients.
      executionInProgress: this.isExecutionActive(),
      ...executionStaleInField(this.executionStaleAtMs()),
      executionStartedBy: this.isExecutionActive() ? this.executionStartedBy : null,
      isEditorResetPending: this.isEditorResetPending,
      isSolutionShown: this.isSolutionShown(),
      interviewerEnabled: this.interviewerEnabled,
      isInterviewerSessionEnded: this.isInterviewerSessionEnded(),
      isScorecardPending: this.pendingScorecard() !== null,
      interviewStartedAt: this.interviewStartedAt?.toISOString() ?? null,
      interviewEndedAt: this.interviewEndedAt?.toISOString() ?? null,
      interviewTargetMinutes: this.interviewTargetMinutes,
      interviewElapsedMs: this.interviewElapsedMs(),
      createdAt: this.createdAt.toISOString(),
      lastActivityAt: this.lastActivityAt.toISOString(),
      stateVersion: this.version,
    };
  }

  /** Full state for the room store, internal fields included. Shares no objects with the room. */
  toJSON(): SerializedRoom {
    return serializeRoom(this, this.#unknownFields);
  }

  /** Rebuilds a room from stored state. Throws a ZodError when the input is invalid. */
  static fromJSON(input: unknown): Room {
    const data = serializedRoomSchema.parse(input);
    const room = new Room(data.roomCode, data.mode, {
      submissionLimit: data.submissionLimit,
      importLimit: data.importLimit,
      customTestCaseLimit: data.customTestCaseLimit,
      gracePeriodMs: data.gracePeriodMs,
      executionStaleMs: data.executionStaleMs,
      hintStreamStaleMs: data.hintStreamStaleMs,
    });
    restoreRoomState(room, data);
    room._yjsToken = data.yjsToken;
    room.#unknownFields = unknownFieldsOf(data);
    return room;
  }
}

// A flag set without a start time never goes stale.
function isStale(startedAt: Date | null, limitMs: number): boolean {
  return startedAt !== null && Date.now() - startedAt.getTime() > limitMs;
}
