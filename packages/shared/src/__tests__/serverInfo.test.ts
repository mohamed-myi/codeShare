import { describe, expect, it } from "vitest";
import {
  interviewerMessageSchema,
  roomInfoResponseSchema,
  userJoinedPayloadSchema,
} from "../validation.js";

// AC-F18, AC-F27, AC-F41 and R-2: the new payload fields have their schemas in the shared package.

describe("roomInfoResponseSchema (AC-F18)", () => {
  const existing = { exists: true, mode: "collaboration", userCount: 1, maxUsers: 2 };

  it("accepts a room that doesn't exist", () => {
    expect(roomInfoResponseSchema.safeParse({ exists: false }).success).toBe(true);
  });

  it("accepts a room with its host's display name and keeps the name", () => {
    const parsed = roomInfoResponseSchema.safeParse({ ...existing, hostDisplayName: "Alex" });

    expect(parsed.success).toBe(true);
    expect(parsed.data).toMatchObject({ ...existing, hostDisplayName: "Alex" });
  });

  it("accepts a room with no host name", () => {
    const parsed = roomInfoResponseSchema.safeParse(existing);

    expect(parsed.success).toBe(true);
    expect(parsed.data?.hostDisplayName ?? null).toBeNull();
  });

  it.each([
    ["a number", 42],
    ["an object", { name: "Alex" }],
    ["an empty name", ""],
    ["a name of only spaces", "   "],
  ])("rejects a host name that is %s", (_label, hostDisplayName) => {
    expect(roomInfoResponseSchema.safeParse({ ...existing, hostDisplayName }).success).toBe(false);
  });

  it("rejects a response without exists", () => {
    expect(roomInfoResponseSchema.safeParse({ hostDisplayName: "Alex" }).success).toBe(false);
  });
});

describe("userJoinedPayloadSchema (AC-F27)", () => {
  const joined = {
    userId: "user-1",
    displayName: "Alex",
    role: "peer",
    mode: "collaboration",
    reconnectToken: "token-1",
    yjsToken: "yjs-1",
    stateVersion: 2,
  };

  it.each([
    true,
    false,
  ])("accepts the join payload with isImportEnabled %s and keeps it", (flag) => {
    const parsed = userJoinedPayloadSchema.safeParse({ ...joined, isImportEnabled: flag });

    expect(parsed.success).toBe(true);
    expect(parsed.data).toMatchObject({ isImportEnabled: flag });
  });

  it.each([
    ["text", "true"],
    ["a number", 1],
    ["null", null],
  ])("rejects isImportEnabled sent as %s", (_label, isImportEnabled) => {
    expect(userJoinedPayloadSchema.safeParse({ ...joined, isImportEnabled }).success).toBe(false);
  });
});

describe("interviewerMessageSchema (AC-F41)", () => {
  const message = {
    id: "00000000-0000-4000-8000-0000000000aa",
    role: "user",
    text: "I'll sort first.",
    timestamp: "2026-12-12T10:00:00.000Z",
    authorName: "Cam",
    problemId: "00000000-0000-4000-8000-000000000001",
  };

  it("accepts a message with its author's name and problem, and keeps both", () => {
    const parsed = interviewerMessageSchema.safeParse(message);

    expect(parsed.success).toBe(true);
    expect(parsed.data).toMatchObject({
      authorName: "Cam",
      problemId: "00000000-0000-4000-8000-000000000001",
    });
  });

  it("accepts an AI message with a trigger", () => {
    const parsed = interviewerMessageSchema.safeParse({
      ...message,
      role: "interviewer",
      trigger: "session_start",
      authorName: "AI interviewer",
    });

    expect(parsed.success).toBe(true);
  });

  it("rejects a message without an author name", () => {
    const { authorName: _authorName, ...withoutAuthor } = message;

    expect(interviewerMessageSchema.safeParse(withoutAuthor).success).toBe(false);
  });

  it("rejects a message without a problem", () => {
    const { problemId: _problemId, ...withoutProblem } = message;

    expect(interviewerMessageSchema.safeParse(withoutProblem).success).toBe(false);
  });

  it.each([
    ["a number", 7],
    ["an empty name", ""],
  ])("rejects an author name that is %s", (_label, authorName) => {
    expect(interviewerMessageSchema.safeParse({ ...message, authorName }).success).toBe(false);
  });
});
