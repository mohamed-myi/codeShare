import {
  displayNameSchema,
  executionStartedBySchema,
  interviewTargetMinutesSchema,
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

/**
 * Version of the stored room format. Bump it only for a change old code can't read;
 * see "Changing the room schema" in docs/architecture.md.
 */
export const ROOM_SCHEMA_VERSION = 1;

const countSchema = z.number().int().nonnegative();
const isoDateSchema = z.iso.datetime();

// Loose: keys from a newer release are kept and written back unchanged.
const serializedUserSchema = z.looseObject({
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
  connectedInstanceId: instanceIdSchema.nullable().default(null),
  hasLeft: z.boolean().default(false),
});

/** Stored form of a Room. Validated on read because it will come from Redis. */
export const serializedRoomSchema = z.looseObject({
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
  lastHintRequestAt: z.record(z.string().min(1), countSchema).default({}),
  customTestCases: z.array(testcaseAddSchema),
  hintHistory: z.array(z.string()),
  // Top level with a default, so rooms stored before it existed load with nothing shown.
  solutionShownProblemId: z.string().min(1).nullable().default(null),
  submissionsUsed: countSchema,
  submissionLimit: countSchema,
  executionInProgress: z.boolean(),
  executionStartedAt: isoDateSchema.nullable(),
  executionClaim: z.string().min(1).nullable(),
  executionStartedBy: executionStartedBySchema.default(null),
  isEditorResetPending: z.boolean().default(false),
  hintStreaming: z.boolean(),
  hintStreamStartedAt: isoDateSchema.nullable(),
  hintStreamClaim: z.string().min(1).nullable(),
  interviewerEnabled: z.boolean(),
  interviewerInterventionsUsed: countSchema,
  interviewerLastInterventionAt: countSchema.nullable(),
  interviewerScorecardsUsed: countSchema,
  interviewerSessionId: z.string().min(1).nullable().default(null),
  interviewerEndedProblemId: z.string().min(1).nullable().default(null),
  interviewerPendingScorecard: z
    .object({
      id: z.string().min(1).max(64),
      trigger: z.enum(["solved", "session_end"]),
      startedAt: countSchema,
    })
    .nullable()
    .default(null),
  // Defaults let rooms stored before the interview timer existed still load.
  interviewStartedAt: isoDateSchema.nullable().default(null),
  interviewEndedAt: isoDateSchema.nullable().default(null),
  interviewTargetMinutes: interviewTargetMinutesSchema.nullable().default(null),
  // Default lets rooms stored before the host name was kept load with no host.
  hostDisplayName: displayNameSchema.nullable().default(null),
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

/** Fields a newer release stored that this one doesn't know, by room and by user id. */
export interface UnknownRoomFields {
  room: Record<string, unknown>;
  usersById: ReadonlyMap<string, Record<string, unknown>>;
}

const KNOWN_ROOM_KEYS: ReadonlySet<string> = new Set(Object.keys(serializedRoomSchema.shape));
const KNOWN_USER_KEYS: ReadonlySet<string> = new Set(Object.keys(serializedUserSchema.shape));
const NO_UNKNOWN_FIELDS: UnknownRoomFields = { room: {}, usersById: new Map() };

export function unknownFieldsOf(data: SerializedRoom): UnknownRoomFields {
  return {
    room: keysOutside(data, KNOWN_ROOM_KEYS),
    usersById: new Map(data.users.map((user) => [user.id, keysOutside(user, KNOWN_USER_KEYS)])),
  };
}

/** Copies room state into its stored form, with unknown fields put back. Shares no objects. */
export function serializeRoom(
  room: Room,
  unknown: UnknownRoomFields = NO_UNKNOWN_FIELDS,
): SerializedRoom {
  return {
    ...structuredClone(unknown.room),
    version: room.version,
    roomCode: room.roomCode,
    mode: room.mode,
    users: room.users.map((user) => ({
      ...structuredClone(unknown.usersById.get(user.id) ?? {}),
      ...user,
    })),
    problemId: room.problemId,
    language: room.language,
    hintsUsed: room.hintsUsed,
    hintLimit: room.hintLimit,
    pendingHintRequest: room.pendingHintRequest ? { ...room.pendingHintRequest } : null,
    lastHintRequestAt: { ...room.lastHintRequestAt },
    customTestCases: structuredClone(room.customTestCases),
    hintHistory: [...room.hintHistory],
    solutionShownProblemId: room.solutionShownProblemId,
    submissionsUsed: room.submissionsUsed,
    submissionLimit: room.submissionLimit,
    executionInProgress: room.executionInProgress,
    executionStartedAt: room.executionStartedAt?.toISOString() ?? null,
    executionClaim: room.executionClaim,
    executionStartedBy: room.executionStartedBy && { ...room.executionStartedBy },
    isEditorResetPending: room.isEditorResetPending,
    hintStreaming: room.hintStreaming,
    hintStreamStartedAt: room.hintStreamStartedAt?.toISOString() ?? null,
    hintStreamClaim: room.hintStreamClaim,
    interviewerEnabled: room.interviewerEnabled,
    interviewerInterventionsUsed: room.interviewerInterventionsUsed,
    interviewerLastInterventionAt: room.interviewerLastInterventionAt,
    interviewerScorecardsUsed: room.interviewerScorecardsUsed,
    interviewerSessionId: room.interviewerSessionId,
    interviewerEndedProblemId: room.interviewerEndedProblemId,
    interviewerPendingScorecard: room.interviewerPendingScorecard && {
      ...room.interviewerPendingScorecard,
    },
    interviewStartedAt: room.interviewStartedAt?.toISOString() ?? null,
    interviewEndedAt: room.interviewEndedAt?.toISOString() ?? null,
    interviewTargetMinutes: room.interviewTargetMinutes,
    hostDisplayName: room.hostDisplayName,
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
  room.users = data.users.map((user) => keysWithin(user, KNOWN_USER_KEYS));
  room.problemId = data.problemId;
  room.language = data.language;
  room.hintsUsed = data.hintsUsed;
  room.hintLimit = data.hintLimit;
  room.pendingHintRequest = data.pendingHintRequest;
  room.lastHintRequestAt = data.lastHintRequestAt;
  room.customTestCases = data.customTestCases;
  room.hintHistory = data.hintHistory;
  room.solutionShownProblemId = data.solutionShownProblemId;
  room.submissionsUsed = data.submissionsUsed;
  room.executionInProgress = data.executionInProgress;
  room.executionStartedAt = toDate(data.executionStartedAt);
  room.executionClaim = data.executionClaim;
  room.executionStartedBy = data.executionStartedBy;
  room.isEditorResetPending = data.isEditorResetPending;
  room.hintStreaming = data.hintStreaming;
  room.hintStreamStartedAt = toDate(data.hintStreamStartedAt);
  room.hintStreamClaim = data.hintStreamClaim;
  room.interviewerEnabled = data.interviewerEnabled;
  room.interviewerInterventionsUsed = data.interviewerInterventionsUsed;
  room.interviewerLastInterventionAt = data.interviewerLastInterventionAt;
  room.interviewerScorecardsUsed = data.interviewerScorecardsUsed;
  room.interviewerSessionId = data.interviewerSessionId;
  room.interviewerEndedProblemId = data.interviewerEndedProblemId;
  room.interviewerPendingScorecard = data.interviewerPendingScorecard;
  room.interviewStartedAt = toDate(data.interviewStartedAt);
  room.interviewEndedAt = toDate(data.interviewEndedAt);
  room.interviewTargetMinutes = data.interviewTargetMinutes;
  room.hostDisplayName = data.hostDisplayName;
  room.llmCallsUsed = data.llmCallsUsed;
  room.importsUsed = data.importsUsed;
  room.createdAt = new Date(data.createdAt);
  room.lastActivityAt = new Date(data.lastActivityAt);
}

function toDate(value: string | null): Date | null {
  return value === null ? null : new Date(value);
}

function keysOutside(value: Record<string, unknown>, known: ReadonlySet<string>) {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !known.has(key)));
}

// Unknown keys stay off live objects, so they can't reach client payloads.
function keysWithin<T extends Record<string, unknown>>(value: T, known: ReadonlySet<string>): T {
  return Object.fromEntries(Object.entries(value).filter(([key]) => known.has(key))) as T;
}
