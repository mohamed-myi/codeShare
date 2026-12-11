import crypto from "node:crypto";
import type {
  CustomTestCase,
  PendingHintRequest,
  RoomMode,
  RoomState,
  RoomUser,
  SupportedLanguage,
  UserRole,
} from "@codeshare/shared";
import { ROOM_LIMITS, TIMEOUTS } from "@codeshare/shared";
import { generateReconnectToken } from "../lib/reconnectToken.js";

// Added to a provider timeout before a lock flag counts as stale.
export const STALE_LOCK_MARGIN_MS = 15_000;
const DEFAULT_EXECUTION_STALE_MS = TIMEOUTS.JUDGE0_REQUEST_MS + STALE_LOCK_MARGIN_MS;
// 15s is the default Groq request timeout.
const DEFAULT_HINT_STREAM_STALE_MS = 15_000 + STALE_LOCK_MARGIN_MS;

interface RoomUserInternal extends RoomUser {
  reconnectToken: string;
  socketId: string | null;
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

  users: RoomUserInternal[] = [];
  problemId: string | null = null;
  language: SupportedLanguage = "python";
  hintsUsed = 0;
  hintLimit = 0;
  pendingHintRequest: PendingHintRequest | null = null;
  customTestCases: CustomTestCase[] = [];
  hintHistory: string[] = [];
  submissionsUsed = 0;
  submissionLimit: number;
  executionInProgress = false;
  executionStartedAt: Date | null = null;
  hintStreaming = false;
  hintStreamStartedAt: Date | null = null;
  interviewerEnabled = false;
  // Kept on the room so toggling the interviewer or switching problems can't reset spend caps.
  interviewerInterventionsUsed = 0;
  interviewerLastInterventionAt: number | null = null;
  interviewerScorecardsUsed = 0;
  llmCallsUsed = 0;
  importsUsed = 0;
  importLimit: number;
  customTestCaseLimit: number;
  gracePeriodMs: number;
  executionStaleMs: number;
  hintStreamStaleMs: number;
  private _yjsToken: string;
  createdAt: Date;
  lastActivityAt: Date;
  gracePeriodTimers = new Map<string, NodeJS.Timeout>();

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
    };
    this.users.push(user);
    this.lastActivityAt = new Date();
    return user;
  }

  removeUser(userId: string): void {
    this.users = this.users.filter((u) => u.id !== userId);
    this.gracePeriodTimers.delete(userId);
  }

  reconnectUser(userId: string, socketId: string): RoomUserInternal | null {
    const user = this.users.find((u) => u.id === userId);
    if (!user) return null;
    user.connected = true;
    user.socketId = socketId;
    user.reconnectToken = generateReconnectToken();
    this.cancelGracePeriod(userId);
    this.lastActivityAt = new Date();
    return user;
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

  startGracePeriod(userId: string, onExpire: () => void): void {
    const timer = setTimeout(() => {
      this.gracePeriodTimers.delete(userId);
      onExpire();
    }, this.gracePeriodMs);
    this.gracePeriodTimers.set(userId, timer);
  }

  cancelGracePeriod(userId: string): void {
    const timer = this.gracePeriodTimers.get(userId);
    if (timer) {
      clearTimeout(timer);
      this.gracePeriodTimers.delete(userId);
    }
  }

  startExecution(): void {
    this.executionInProgress = true;
    this.executionStartedAt = new Date();
  }

  finishExecution(): void {
    this.executionInProgress = false;
    this.executionStartedAt = null;
  }

  startHintStream(): void {
    this.hintStreaming = true;
    this.hintStreamStartedAt = new Date();
  }

  finishHintStream(): void {
    this.hintStreaming = false;
    this.hintStreamStartedAt = null;
  }

  isExecutionActive(): boolean {
    return this.executionInProgress && !isStale(this.executionStartedAt, this.executionStaleMs);
  }

  isHintStreamActive(): boolean {
    return this.hintStreaming && !isStale(this.hintStreamStartedAt, this.hintStreamStaleMs);
  }

  canExecute(): { allowed: boolean; reason?: string } {
    if (!this.problemId) {
      return { allowed: false, reason: "Select a problem before running code." };
    }
    if (this.isExecutionActive()) {
      return { allowed: false, reason: "Execution already in progress." };
    }
    if (this.submissionsUsed >= this.submissionLimit) {
      return {
        allowed: false,
        reason: `Session execution limit reached (${this.submissionLimit}/${this.submissionLimit}).`,
      };
    }
    return { allowed: true };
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
    this.pendingHintRequest = null;
    this.customTestCases = [];
    this.lastActivityAt = new Date();
  }

  isFull(): boolean {
    return this.users.length >= this.maxUsers;
  }

  connectedUserCount(): number {
    return this.users.filter((u) => u.connected).length;
  }

  occupiedUserCount(): number {
    return this.users.length;
  }

  toSyncPayload(): RoomState {
    return {
      roomCode: this.roomCode,
      mode: this.mode,
      maxUsers: this.maxUsers,
      users: this.users.map(({ reconnectToken: _rt, socketId: _sid, ...u }) => u),
      problemId: this.problemId,
      language: this.language,
      hintsUsed: this.hintsUsed,
      hintLimit: this.hintLimit,
      pendingHintRequest: this.pendingHintRequest,
      customTestCases: this.customTestCases,
      submissionsUsed: this.submissionsUsed,
      submissionLimit: this.submissionLimit,
      executionInProgress: this.executionInProgress,
      interviewerEnabled: this.interviewerEnabled,
      createdAt: this.createdAt.toISOString(),
      lastActivityAt: this.lastActivityAt.toISOString(),
    };
  }
}

// A flag set without a start time never goes stale.
function isStale(startedAt: Date | null, limitMs: number): boolean {
  return startedAt !== null && Date.now() - startedAt.getTime() > limitMs;
}
