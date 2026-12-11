import { describe, expect, it } from "vitest";
import type { RoomState } from "../types.js";
import {
  executionRenewedPayloadSchema,
  executionStartedPayloadSchema,
  roomStateOrderSchema,
  solutionRevealedPayloadSchema,
} from "../validation.js";

const OLD_SERVER_STATE: RoomState = {
  roomCode: "abc-xyz",
  mode: "collaboration",
  maxUsers: 2,
  users: [],
  problemId: null,
  language: "python",
  hintsUsed: 0,
  hintLimit: 0,
  pendingHintRequest: null,
  hintStreamActive: false,
  customTestCases: [],
  submissionsUsed: 0,
  submissionLimit: 20,
  executionInProgress: false,
  isEditorResetPending: false,
  interviewerEnabled: false,
  createdAt: "2026-01-01T00:00:00.000Z",
  lastActivityAt: "2026-01-01T00:00:00.000Z",
};

describe("roomStateOrderSchema", () => {
  it("parses a full state from an older server, which has no stateVersion", () => {
    const parsed = roomStateOrderSchema.safeParse(OLD_SERVER_STATE);

    expect(parsed.data).toEqual({
      roomCode: "abc-xyz",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
  });

  it.each([0, 1, 42])("keeps stateVersion %d", (stateVersion) => {
    const parsed = roomStateOrderSchema.safeParse({ ...OLD_SERVER_STATE, stateVersion });

    expect(parsed.data?.stateVersion).toBe(stateVersion);
  });

  it.each([
    ["a negative stateVersion", { stateVersion: -1 }],
    ["a fractional stateVersion", { stateVersion: 1.5 }],
    ["a string stateVersion", { stateVersion: "3" }],
    ["a null stateVersion", { stateVersion: null }],
    ["an empty room code", { roomCode: "" }],
    ["no creation time", { createdAt: undefined }],
  ])("rejects %s", (_name, overrides) => {
    expect(roomStateOrderSchema.safeParse({ ...OLD_SERVER_STATE, ...overrides }).success).toBe(
      false,
    );
  });
});

describe("event payload schemas with a stateVersion", () => {
  const cases = [
    ["execution started", executionStartedPayloadSchema, { executionType: "run" }],
    ["execution renewed", executionRenewedPayloadSchema, { executionStaleInMs: 45_000 }],
    ["solution revealed", solutionRevealedPayloadSchema, { solution: "def solve(): pass" }],
  ] as const;

  it.each(cases)("%s keeps the version", (_name, schema, payload) => {
    expect(schema.safeParse({ ...payload, stateVersion: 3 }).data).toEqual({
      ...payload,
      stateVersion: 3,
    });
  });

  it.each(cases)("%s parses a payload from an older server", (_name, schema, payload) => {
    expect(schema.safeParse(payload).data).toEqual(payload);
  });

  it.each(cases)("%s rejects an invalid version", (_name, schema, payload) => {
    expect(schema.safeParse({ ...payload, stateVersion: -1 }).success).toBe(false);
  });
});
