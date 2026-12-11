import {
  ROOM_LIMITS,
  RoomMode,
  roomCodeSchema,
  SUPPORTED_LANGUAGES,
  testcaseAddSchema,
  UserRole,
} from "@codeshare/shared";
import { z } from "zod";

const countSchema = z.number().int().nonnegative();
const isoDateSchema = z.iso.datetime();

const serializedUserSchema = z.object({
  id: z.string().min(1),
  displayName: z.string(),
  role: z.enum(UserRole),
  connected: z.boolean(),
  reconnectToken: z.string().min(1),
  socketId: z.string().min(1).nullable(),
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
    .object({ requestedBy: z.string().min(1), requestedAt: isoDateSchema })
    .nullable(),
  customTestCases: z.array(testcaseAddSchema),
  hintHistory: z.array(z.string()),
  submissionsUsed: countSchema,
  submissionLimit: countSchema,
  executionInProgress: z.boolean(),
  executionStartedAt: isoDateSchema.nullable(),
  hintStreaming: z.boolean(),
  hintStreamStartedAt: isoDateSchema.nullable(),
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
