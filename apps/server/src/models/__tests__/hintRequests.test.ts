import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  approveHintRequest,
  cancelHintRequestOnDisconnect,
  denyHintRequest,
  expireHintRequest,
  type OpenHintRequestOptions,
  openHintRequest,
} from "../hintRequests.js";
import { Room } from "../Room.js";

const PROBLEM_ID = "problem-1";
const NOW = Date.parse("2026-01-02T03:04:05.000Z");
const CONSENT_MS = 30_000;

function openOptions(overrides: Partial<OpenHintRequestOptions> = {}): OpenHintRequestOptions {
  return {
    socketId: "socket-a",
    requestId: "request-1",
    now: NOW,
    cooldownMs: 5_000,
    consentMs: CONSENT_MS,
    ...overrides,
  };
}

describe("hint request mutators", () => {
  let room: Room;
  let aliceId: string;
  let bobId: string;

  beforeEach(() => {
    room = new Room("abc-xyz", "collaboration");
    aliceId = room.addUser("Alice", "peer", "socket-a").id;
    bobId = room.addUser("Bob", "peer", "socket-b").id;
    room.problemId = PROBLEM_ID;
    room.hintLimit = 2;
  });

  function disconnect(userId: string): void {
    const user = room.users.find((candidate) => candidate.id === userId);
    if (!user) throw new Error("unknown user");
    user.connected = false;
    user.socketId = null;
  }

  function openPending(): void {
    const opened = openHintRequest(room, openOptions());
    if (opened.kind !== "pending") throw new Error(`expected pending, got ${opened.kind}`);
  }

  describe("openHintRequest", () => {
    it("returns the target without a pending request when the requester is alone", () => {
      disconnect(bobId);
      room.hintsUsed = 1;

      expect(openHintRequest(room, openOptions())).toEqual({
        kind: "solo",
        target: { problemId: PROBLEM_ID, hintIndex: 1 },
      });
      expect(room.pendingHintRequest).toBeNull();
    });

    it("stores a pending request with its id and expiry when another user is connected", () => {
      const opened = openHintRequest(room, openOptions());

      expect(opened).toMatchObject({
        kind: "pending",
        requestId: "request-1",
        approverSocketId: "socket-b",
        notice: {
          requestId: "request-1",
          requestedBy: aliceId,
          displayName: "Alice",
          hintsUsed: 0,
          hintLimit: 2,
        },
      });
      expect(room.pendingHintRequest).toEqual({
        requestedBy: aliceId,
        requestedAt: new Date(NOW).toISOString(),
        requestId: "request-1",
        expiresAt: new Date(NOW + CONSENT_MS).toISOString(),
      });
    });

    it("sends time left on the sync and live prompt, and omits it once resolved", () => {
      vi.useFakeTimers({ now: NOW });
      try {
        const opened = openHintRequest(room, openOptions());
        expect(opened).toMatchObject({
          notice: { expiresInMs: CONSENT_MS },
          sync: { hintRequestExpiresInMs: CONSENT_MS },
        });
        vi.advanceTimersByTime(4000);
        expect(room.toSyncPayload().hintRequestExpiresInMs).toBe(CONSENT_MS - 4000);
        expect(openHintRequest(room, openOptions({ now: NOW + 4000 }))).toMatchObject({
          pendingNotice: { expiresInMs: CONSENT_MS - 4000 },
        });
        vi.advanceTimersByTime(CONSENT_MS);
        expect(room.toSyncPayload().hintRequestExpiresInMs).toBe(0);
        expireHintRequest(room, { requestId: "request-1", now: Date.now() });
        expect(room.toSyncPayload()).not.toHaveProperty("hintRequestExpiresInMs");
      } finally {
        vi.useRealTimers();
      }
    });

    it("sends the request id but not the expiry in the sync payload", () => {
      const opened = openHintRequest(room, openOptions());
      if (opened.kind !== "pending") throw new Error("expected pending");

      expect(opened.sync.pendingHintRequest).toEqual({
        requestedBy: aliceId,
        requestedAt: new Date(NOW).toISOString(),
        requestId: "request-1",
      });
      expect(room.toSyncPayload().pendingHintRequest).toEqual(opened.sync.pendingHintRequest);
    });

    it("applies the cooldown per user, also from a new socket", () => {
      disconnect(bobId);
      openHintRequest(room, openOptions());
      room.reconnectUser(aliceId, "socket-a2");

      const again = openHintRequest(room, openOptions({ socketId: "socket-a2", now: NOW + 1_000 }));

      expect(again).toMatchObject({ kind: "rejected", reason: "cooldown_active" });
      expect(
        openHintRequest(room, openOptions({ socketId: "socket-a2", now: NOW + 5_000 })),
      ).toEqual({ kind: "solo", target: { problemId: PROBLEM_ID, hintIndex: 0 } });
    });

    it("starts the cooldown even when a later check rejects the request", () => {
      room.problemId = null;

      expect(openHintRequest(room, openOptions())).toMatchObject({
        reason: "problem_not_selected",
      });
      expect(openHintRequest(room, openOptions({ now: NOW + 1 }))).toMatchObject({
        reason: "cooldown_active",
      });
    });

    it("doesn't apply one user's cooldown to the other user", () => {
      openPending();
      room.pendingHintRequest = null;

      expect(openHintRequest(room, openOptions({ socketId: "socket-b" }))).toMatchObject({
        kind: "pending",
        approverSocketId: "socket-a",
      });
    });

    it.each<[string, (target: Room) => void, string]>([
      ["no hints are left", (target) => (target.hintsUsed = 2), "hint_limit_reached"],
      ["code is running", (target) => target.startExecution(), "execution_in_progress"],
    ])("rejects the request when %s", (_label, arrange, reason) => {
      room.hintLimit = 1;
      arrange(room);

      expect(openHintRequest(room, openOptions())).toMatchObject({ kind: "rejected", reason });
      expect(room.pendingHintRequest).toBeNull();
    });

    it("rejects the request while a fresh stream holds the claim", () => {
      room.startHintStream({ problemId: PROBLEM_ID, hintIndex: 0, llmCallLimit: 15, claim: "c" });

      expect(openHintRequest(room, openOptions())).toMatchObject({
        reason: "hint_streaming_in_progress",
      });
    });

    it("returns the pending request to a rejected approver so its prompt can come back", () => {
      openPending();

      const rejected = openHintRequest(room, openOptions({ socketId: "socket-b" }));

      expect(rejected).toEqual({
        kind: "rejected",
        reason: "hint_request_pending",
        hintsUsed: 0,
        hintLimit: 2,
        pendingNotice: {
          expiresInMs: CONSENT_MS,
          requestId: "request-1",
          requestedBy: aliceId,
          displayName: "Alice",
          hintsUsed: 0,
          hintLimit: 2,
        },
      });
    });

    it("returns the pending request to the requester too, so its waiting state can come back", () => {
      openPending();

      const rejected = openHintRequest(room, openOptions({ now: NOW + 10_000 }));

      expect(rejected).toMatchObject({
        reason: "hint_request_pending",
        pendingNotice: { requestedBy: aliceId },
      });
    });

    it("gives no pending notice when no request is pending", () => {
      room.hintsUsed = room.hintLimit;

      expect(openHintRequest(room, openOptions())).toMatchObject({ pendingNotice: null });
    });

    it.each<[string, (target: Room) => void, string]>([
      ["the cooldown", (target) => (target.lastHintRequestAt[bobId] = NOW), "cooldown_active"],
      ["the hint limit", (target) => (target.hintsUsed = target.hintLimit), "hint_limit_reached"],
      ["a running execution", (target) => target.startExecution(), "execution_in_progress"],
    ])("returns the pending request with a rejection for %s", (_label, arrange, reason) => {
      openPending();
      arrange(room);

      expect(
        openHintRequest(room, openOptions({ socketId: "socket-b", now: NOW + 1 })),
      ).toMatchObject({
        reason,
        pendingNotice: { requestId: "request-1", requestedBy: aliceId },
      });
    });

    it("resolves a past-due request before it handles the new one", () => {
      openPending();

      const opened = openHintRequest(
        room,
        openOptions({ socketId: "socket-b", requestId: "request-2", now: NOW + CONSENT_MS }),
      );

      expect(opened).toMatchObject({
        kind: "pending",
        requestId: "request-2",
        requesterId: bobId,
        expired: { requestId: "request-1", requesterId: aliceId, requesterSocketId: "socket-a" },
      });
      expect(room.pendingHintRequest?.requestId).toBe("request-2");
    });

    it("resolves a past-due request even when the new request is rejected", () => {
      openPending();
      room.lastHintRequestAt[bobId] = NOW + CONSENT_MS - 1;

      const rejected = openHintRequest(
        room,
        openOptions({ socketId: "socket-b", now: NOW + CONSENT_MS }),
      );

      expect(rejected).toMatchObject({
        kind: "rejected",
        reason: "cooldown_active",
        pendingNotice: null,
        expired: { requestId: "request-1" },
      });
      expect(room.pendingHintRequest).toBeNull();
    });

    it("keeps a request that isn't due yet", () => {
      openPending();

      const rejected = openHintRequest(
        room,
        openOptions({ socketId: "socket-b", now: NOW + CONSENT_MS - 1 }),
      );

      expect(rejected).toMatchObject({ reason: "hint_request_pending" });
      expect(rejected).not.toHaveProperty("expired");
      expect(room.pendingHintRequest?.requestId).toBe("request-1");
    });

    it("rejects a socket that isn't in the room and changes nothing", () => {
      const before = room.toJSON();

      expect(openHintRequest(room, openOptions({ socketId: "socket-x" }))).toMatchObject({
        reason: "not_in_room",
      });
      expect(room.toJSON()).toEqual(before);
    });

    it("drops cooldown entries of users who left the room", () => {
      room.lastHintRequestAt = { gone: NOW };

      openHintRequest(room, openOptions());

      expect(room.lastHintRequestAt).toEqual({ [aliceId]: NOW });
    });
  });

  describe("approveHintRequest", () => {
    it("resolves the pending request once and returns its target", () => {
      openPending();
      room.hintsUsed = 1;

      const first = approveHintRequest(room, {
        socketId: "socket-b",
        requestId: "request-1",
        now: NOW + 1_000,
      });
      const second = approveHintRequest(room, {
        socketId: "socket-b",
        requestId: "request-1",
        now: NOW + 1_000,
      });

      expect(first).toMatchObject({
        kind: "approved",
        target: { problemId: PROBLEM_ID, hintIndex: 1 },
        resolution: { requestId: "request-1", requesterId: aliceId, requesterSocketId: "socket-a" },
      });
      expect(second).toEqual({ kind: "none" });
      expect(room.pendingHintRequest).toBeNull();
    });

    it("doesn't let the requester approve its own request", () => {
      openPending();

      expect(
        approveHintRequest(room, { socketId: "socket-a", requestId: "request-1", now: NOW }),
      ).toEqual({
        kind: "not_allowed",
      });
      expect(room.pendingHintRequest?.requestId).toBe("request-1");
    });

    it("resolves an approval at or after the expiry as a timeout", () => {
      openPending();

      const late = approveHintRequest(room, {
        socketId: "socket-b",
        requestId: "request-1",
        now: NOW + CONSENT_MS,
      });

      expect(late).toMatchObject({ kind: "expired", resolution: { requesterId: aliceId } });
      expect(room.pendingHintRequest).toBeNull();
    });

    it("ignores an approval for another request and returns the current state", () => {
      openPending();

      const answer = approveHintRequest(room, { socketId: "socket-b", requestId: "old", now: NOW });

      expect(answer).toEqual({ kind: "mismatch", sync: room.toSyncPayload() });
      expect(room.pendingHintRequest?.requestId).toBe("request-1");
    });
  });

  describe("denyHintRequest", () => {
    it("resolves the pending request once", () => {
      openPending();

      expect(
        denyHintRequest(room, { socketId: "socket-b", requestId: "request-1", now: NOW }),
      ).toMatchObject({
        kind: "denied",
        resolution: { requesterSocketId: "socket-a" },
      });
      expect(
        denyHintRequest(room, { socketId: "socket-b", requestId: "request-1", now: NOW }),
      ).toEqual({ kind: "none" });
    });

    it("doesn't let the requester deny its own request", () => {
      openPending();

      expect(
        denyHintRequest(room, { socketId: "socket-a", requestId: "request-1", now: NOW }),
      ).toEqual({ kind: "not_allowed" });
      expect(room.pendingHintRequest).not.toBeNull();
    });

    it("ignores a deny for another request and returns the current state", () => {
      openPending();

      const answer = denyHintRequest(room, { socketId: "socket-b", requestId: "old", now: NOW });

      expect(answer).toEqual({ kind: "mismatch", sync: room.toSyncPayload() });
      expect(room.pendingHintRequest?.requestId).toBe("request-1");
    });

    it("resolves a deny at or after the expiry as a timeout", () => {
      openPending();

      const late = denyHintRequest(room, {
        socketId: "socket-b",
        requestId: "request-1",
        now: NOW + CONSENT_MS,
      });

      expect(late).toMatchObject({ kind: "expired", resolution: { requesterId: aliceId } });
      expect(room.pendingHintRequest).toBeNull();
    });
  });

  describe("expireHintRequest", () => {
    it("ignores a firing for another request", () => {
      openPending();

      expect(expireHintRequest(room, { requestId: "other", now: NOW + CONSENT_MS })).toEqual({
        kind: "stale",
      });
      expect(room.pendingHintRequest?.requestId).toBe("request-1");
    });

    it("reports the time left when it fires early", () => {
      openPending();

      expect(
        expireHintRequest(room, { requestId: "request-1", now: NOW + CONSENT_MS - 2 }),
      ).toEqual({ kind: "not_due", remainingMs: 2 });
      expect(room.pendingHintRequest).not.toBeNull();
    });

    it("clears the request at its expiry, and a second firing is a no-op", () => {
      openPending();

      const first = expireHintRequest(room, { requestId: "request-1", now: NOW + CONSENT_MS });
      const second = expireHintRequest(room, { requestId: "request-1", now: NOW + CONSENT_MS });

      expect(first).toMatchObject({
        kind: "expired",
        resolution: { requesterSocketId: "socket-a" },
      });
      expect(second).toEqual({ kind: "stale" });
      expect(room.pendingHintRequest).toBeNull();
    });
  });

  describe("cancelHintRequestOnDisconnect", () => {
    it("cancels when the requester's socket leaves, before or after it is marked", () => {
      openPending();
      expect(cancelHintRequestOnDisconnect(room, { socketId: "socket-a" })).toMatchObject({
        requesterId: aliceId,
        requesterSocketId: null,
      });

      openHintRequest(room, openOptions({ socketId: "socket-b" }));
      disconnect(bobId);
      expect(cancelHintRequestOnDisconnect(room, { socketId: "socket-b" })).toMatchObject({
        requesterId: bobId,
        requesterSocketId: null,
      });
      expect(room.pendingHintRequest).toBeNull();
    });

    it("cancels when the approver leaves and returns the requester's socket", () => {
      openPending();

      expect(cancelHintRequestOnDisconnect(room, { socketId: "socket-b" })).toMatchObject({
        requestId: "request-1",
        requesterSocketId: "socket-a",
      });
      expect(room.pendingHintRequest).toBeNull();
    });

    it("ignores a socket that isn't one of the 2 users", () => {
      openPending();

      expect(cancelHintRequestOnDisconnect(room, { socketId: "socket-x" })).toBeNull();
      expect(room.pendingHintRequest).not.toBeNull();
    });

    it("does nothing when no request is pending", () => {
      expect(cancelHintRequestOnDisconnect(room, { socketId: "socket-a" })).toBeNull();
    });
  });
});
