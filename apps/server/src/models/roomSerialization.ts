import {
  ROOM_LIMITS,
  RoomMode,
  roomCodeSchema,
  SUPPORTED_LANGUAGES,
  testcaseAddSchema,
  UserRole,
} from "@codeshare/shared";
import { z } from "zod";
import { instanceIdSchema } from "./connectionOwner.js";
import type { Room } from "./Room.js";

const countSchema = z.number().int().nonnegative();
const isoDateSchema = z.iso.datetime();

const serializedUserSchema = z.object({
  id: z.string().min(1),
  displayName: z.string(),
  role: z.enum(UserRole),
  connected: z.boolean(),
  reconnectToken: z.string().min(1),
  socketId: z.string().min(1).nullable(),
  // Defaults let rooms stored before these fields existed still load.
  disconnectedAt: countSchema.nullable().default(null),
  previousReconnectToken: z.string().min(1).nullable().default(null),
  previousTokenRotatedAt: countSchema.nullable().default(null),
  connectedInstanceId: instanceIdSchema.nullable(),
});

/** Stored form of a Room. Validated on read because it will come from Redis. */
export const serializedRoomSchema = z.object({
  version: countSchema,
  roomCode: roomCodeSchema,
  mode: z.enum(RoomMode),
  users: z.array(serializedUserSchema).max(ROOM_LIMITS.MAX_USERS),
  problemId: z.string().min(1).nullable(),
  language: z.enum(SUPPORTED_LANGUAGES),
  hintsUsed: countSchema,
  hintLimit: countSchema,
  pendingHintRequest: z
    .object({
      requestedBy: z.string().min(1),
      requestedAt: isoDateSchema,
      requestId: z.string().min(1),
      expiresAt: isoDateSchema,
    })
    .nullable(),
  lastHintRequestAt: z.record(z.string().min(1), countSchema),
  customTestCases: z.array(testcaseAddSchema),
  hintHistory: z.array(z.string()),
  submissionsUsed: countSchema,
  submissionLimit: countSchema,
  executionInProgress: z.boolean(),
  executionStartedAt: isoDateSchema.nullable(),
  executionClaim: z.string().min(1).nullable(),
  hintStreaming: z.boolean(),
  hintStreamStartedAt: isoDateSchema.nullable(),
  hintStreamClaim: z.string().min(1).nullable(),
  interviewerEnabled: z.boolean(),
  interviewerInterventionsUsed: countSchema,
  interviewerLastInterventionAt: countSchema.nullable(),
  interviewerScorecardsUsed: countSchema,
  llmCallsUsed: countSchema,
  importsUsed: countSchema,
  importLimit: countSchema,
  customTestCaseLimit: countSchema,
  gracePeriodMs: countSchema,
  executionStaleMs: countSchema,
  hintStreamStaleMs: countSchema,
  yjsToken: z.string().regex(/^[0-9a-f]{32}$/),
  createdAt: isoDateSchema,
  lastActivityAt: isoDateSchema,
});

export type SerializedRoom = z.infer<typeof serializedRoomSchema>;

/** Copies room state into its stored form. Shares no objects with the room. */
export function serializeRoom(room: Room): SerializedRoom {
  return {
    version: room.version,
    roomCode: room.roomCode,
    mode: room.mode,
    users: room.users.map((user) => ({ ...user })),
    problemId: room.problemId,
    language: room.language,
    hintsUsed: room.hintsUsed,
    hintLimit: room.hintLimit,
    pendingHintRequest: room.pendingHintRequest ? { ...room.pendingHintRequest } : null,
    lastHintRequestAt: { ...room.lastHintRequestAt },
    customTestCases: structuredClone(room.customTestCases),
    hintHistory: [...room.hintHistory],
    submissionsUsed: room.submissionsUsed,
    submissionLimit: room.submissionLimit,
    executionInProgress: room.executionInProgress,
    executionStartedAt: room.executionStartedAt?.toISOString() ?? null,
    executionClaim: room.executionClaim,
    hintStreaming: room.hintStreaming,
    hintStreamStartedAt: room.hintStreamStartedAt?.toISOString() ?? null,
    hintStreamClaim: room.hintStreamClaim,
    interviewerEnabled: room.interviewerEnabled,
    interviewerInterventionsUsed: room.interviewerInterventionsUsed,
    interviewerLastInterventionAt: room.interviewerLastInterventionAt,
    interviewerScorecardsUsed: room.interviewerScorecardsUsed,
    llmCallsUsed: room.llmCallsUsed,
    importsUsed: room.importsUsed,
    importLimit: room.importLimit,
    customTestCaseLimit: room.customTestCaseLimit,
    gracePeriodMs: room.gracePeriodMs,
    executionStaleMs: room.executionStaleMs,
    hintStreamStaleMs: room.hintStreamStaleMs,
    yjsToken: room.yjsToken,
    createdAt: room.createdAt.toISOString(),
    lastActivityAt: room.lastActivityAt.toISOString(),
  };
}

/** Writes validated stored state onto a room built from the same data. */
export function restoreRoomState(room: Room, data: SerializedRoom): void {
  room.version = data.version;
  room.users = data.users;
  room.problemId = data.problemId;
  room.language = data.language;
  room.hintsUsed = data.hintsUsed;
  room.hintLimit = data.hintLimit;
  room.pendingHintRequest = data.pendingHintRequest;
  room.lastHintRequestAt = data.lastHintRequestAt;
  room.customTestCases = data.customTestCases;
  room.hintHistory = data.hintHistory;
  room.submissionsUsed = data.submissionsUsed;
  room.executionInProgress = data.executionInProgress;
  room.executionStartedAt = toDate(data.executionStartedAt);
  room.executionClaim = data.executionClaim;
  room.hintStreaming = data.hintStreaming;
  room.hintStreamStartedAt = toDate(data.hintStreamStartedAt);
  room.hintStreamClaim = data.hintStreamClaim;
  room.interviewerEnabled = data.interviewerEnabled;
  room.interviewerInterventionsUsed = data.interviewerInterventionsUsed;
  room.interviewerLastInterventionAt = data.interviewerLastInterventionAt;
  room.interviewerScorecardsUsed = data.interviewerScorecardsUsed;
  room.llmCallsUsed = data.llmCallsUsed;
  room.importsUsed = data.importsUsed;
  room.createdAt = new Date(data.createdAt);
  room.lastActivityAt = new Date(data.lastActivityAt);
}

function toDate(value: string | null): Date | null {
  return value === null ? null : new Date(value);
}
