import type { ProblemLoadedPayload, RoomState, UserJoinedPayload } from "@codeshare/shared";
import type { Socket } from "socket.io-client";
import { vi } from "vitest";
import { createRoomSocketHandlers } from "../../providers/roomSocketBindings.ts";
import {
  type ClientRoomState,
  initialRoomState,
  type RoomAction,
  roomReducer,
} from "../../reducers/roomReducer.ts";

export const ROOM_CODE = "abc-xyz";
const CREATED_AT = "2026-01-01T00:00:00.000Z";

export const PENDING_HINT = { requestedBy: "user-2", requestedAt: CREATED_AT, requestId: "req-1" };

/** A full room state. A version of undefined leaves the field out. */
export function syncAt(
  stateVersion: number | undefined,
  overrides: Partial<RoomState> = {},
): RoomState {
  return {
    roomCode: ROOM_CODE,
    mode: "collaboration",
    maxUsers: 2,
    users: [],
    problemId: "p1",
    language: "python",
    hintsUsed: 0,
    hintLimit: 2,
    pendingHintRequest: null,
    hintStreamActive: false,
    customTestCases: [],
    submissionsUsed: 0,
    submissionLimit: 20,
    executionInProgress: false,
    isEditorResetPending: false,
    interviewerEnabled: false,
    createdAt: CREATED_AT,
    lastActivityAt: CREATED_AT,
    ...(stateVersion === undefined ? {} : { stateVersion }),
    ...overrides,
  };
}

export function problemLoadedAt(
  stateVersion: number | undefined,
  problemId: string,
): ProblemLoadedPayload {
  return {
    problem: {
      id: problemId,
      slug: `slug-${problemId}`,
      title: `Problem ${problemId}`,
      difficulty: "easy",
      category: "Arrays",
      description: "...",
      constraints: [],
      hasSolution: false,
      timeLimitMs: 5000,
      source: "curated",
      sourceUrl: null,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    },
    visibleTestCases: [
      { id: "t1", problemId, input: { n: 1 }, expectedOutput: 1, isVisible: true, orderIndex: 0 },
    ],
    boilerplate: "",
    parameterNames: ["n"],
    ...(stateVersion === undefined ? {} : { stateVersion }),
  };
}

/** This user's own join carries tokens; the partner's doesn't. */
export function joinedAt(stateVersion: number, isOwn: boolean): UserJoinedPayload {
  const token = isOwn ? "b".repeat(32) : "";
  return {
    userId: isOwn ? "user-1" : "user-2",
    displayName: isOwn ? "Alice" : "Bob",
    role: "peer",
    mode: "collaboration",
    reconnectToken: token,
    yjsToken: token,
    stateVersion,
    isImportEnabled: true,
  };
}

/** Socket handlers wired to the real reducer, so tests check the state a user sees. */
export function setupOrderedRoom() {
  let state: ClientRoomState = initialRoomState;
  const dispatch = vi.fn((action: RoomAction) => {
    state = roomReducer(state, action);
  });
  const logger = { debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const handlers = createRoomSocketHandlers({
    dispatch,
    logger,
    roomCode: ROOM_CODE,
    socket: { id: "socket-1", io: { reconnection: vi.fn() } } as unknown as Socket,
    logSessionPersistFailure: vi.fn(),
  });
  const lockExpiries = () =>
    dispatch.mock.calls.filter(([action]) => action.type === "EXECUTION_LOCK_EXPIRED").length;
  return { handlers, logger, state: () => state, lockExpiries };
}
