import { SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLogger } from "../../lib/logger.js";
import { currentRequestId } from "../../lib/requestContext.js";
import { createAuthMiddleware } from "../../middleware/authMiddleware.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import { setupSocketIO } from "../../ws/socketio.js";
import { createRoomHandle } from "../helpers/roomHandle.js";
import { createTestClient, createTestServer, waitForEvent } from "../helpers/socketTestHelper.js";

const logger = createLogger("silent");

describe("Auth middleware", () => {
  let cleanup: (() => Promise<void>) | undefined;
  const clients: ClientSocket[] = [];

  afterEach(async () => {
    for (const c of clients) c.disconnect();
    clients.length = 0;
    if (cleanup) {
      await cleanup();
      cleanup = undefined;
    }
  });

  async function setup(mode: "collaboration" | "interview" = "collaboration") {
    const store = new MemoryRoomStore();
    const room = await createRoomHandle(store, mode);
    const server = await createTestServer();
    cleanup = server.cleanup;

    setupSocketIO(server.io, logger, { roomStore: store });

    // Apply per-event middleware to each connecting socket
    const authMiddleware = createAuthMiddleware(store);
    server.io.on("connection", (socket) => {
      socket.use(authMiddleware(socket));
    });

    return { server, room };
  }

  it("keeps each event's request id through its handler's awaits on a real socket", async () => {
    const store = new MemoryRoomStore();
    const room = await createRoomHandle(store, "collaboration");
    const server = await createTestServer();
    cleanup = server.cleanup;
    const seen: Array<{ before?: string; after?: string }> = [];
    let resumeFirst = () => {};
    const firstPaused = new Promise<void>((resolve) => {
      resumeFirst = resolve;
    });
    server.io.on("connection", (socket) => {
      socket.use(createAuthMiddleware(store)(socket));
      socket.on(SocketEvents.USER_JOIN, async () => {
        const entry: { before?: string; after?: string } = { before: currentRequestId() };
        seen.push(entry);
        if (seen.length === 1) await firstPaused;
        else resumeFirst();
        entry.after = currentRequestId();
      });
    });
    const client = createTestClient(server.port, room.roomCode);
    clients.push(client);
    await waitForEvent(client, "connect");

    client.emit(SocketEvents.USER_JOIN, { displayName: "Alice" });
    client.emit(SocketEvents.USER_JOIN, { displayName: "Alice" });

    await vi.waitFor(() => expect(seen.map((entry) => entry.after)).toHaveLength(2));
    await vi.waitFor(() => expect(seen[0].after).toBeDefined());
    expect(seen[0].before).toEqual(expect.any(String));
    expect(seen[0].after).toBe(seen[0].before);
    expect(seen[1].after).toBe(seen[1].before);
    expect(seen[0].before).not.toBe(seen[1].before);
  });

  it("silently drops events from socket not associated with any room user", async () => {
    const { server, room } = await setup();

    const client = createTestClient(server.port, room.roomCode);
    clients.push(client);
    await waitForEvent(client, "connect");

    let receivedRejection = false;
    client.on(SocketEvents.EVENT_REJECTED, () => {
      receivedRejection = true;
    });

    client.emit(SocketEvents.CODE_RUN);

    await new Promise((r) => setTimeout(r, 200));
    expect(receivedRejection).toBe(false);
  });

  it("allows user:join to bypass membership check", async () => {
    const { server, room } = await setup();

    const client = createTestClient(server.port, room.roomCode);
    clients.push(client);
    await waitForEvent(client, "connect");

    let dropped = false;
    client.on(SocketEvents.EVENT_REJECTED, () => {
      dropped = true;
    });

    client.emit(SocketEvents.USER_JOIN, { displayName: "Alice" });

    await new Promise((r) => setTimeout(r, 200));
    expect(dropped).toBe(false);
  });

  it("passes events from room member with correct role", async () => {
    const { server, room } = await setup();
    const downstreamHandler = vi.fn();

    server.io.on("connection", (socket) => {
      socket.on(SocketEvents.CODE_RUN, downstreamHandler);
    });

    const client = createTestClient(server.port, room.roomCode);
    clients.push(client);
    await waitForEvent(client, "connect");

    await room.edit((draft) => {
      draft.addUser("Alice", "peer", client.id as string);
      draft.problemId = "problem-1";
    });

    let rejected = false;
    client.on(SocketEvents.EVENT_REJECTED, () => {
      rejected = true;
    });

    client.emit(SocketEvents.CODE_RUN);

    await new Promise((r) => setTimeout(r, 200));
    expect(rejected).toBe(false);
    expect(downstreamHandler).toHaveBeenCalledTimes(1);
  });

  it("rejects problem:select from candidate in interview mode", async () => {
    const { server, room } = await setup("interview");

    const client = createTestClient(server.port, room.roomCode);
    clients.push(client);
    await waitForEvent(client, "connect");

    await room.edit((draft) => {
      draft.addUser("Candidate", "candidate", client.id as string);
    });

    const rejectionPromise = waitForEvent<{ event: string; reason: string }>(
      client,
      SocketEvents.EVENT_REJECTED,
    );
    client.emit(SocketEvents.PROBLEM_SELECT, { problemId: "some-uuid" });

    const rejection = await rejectionPromise;

    expect(rejection.event).toBe(SocketEvents.PROBLEM_SELECT);
    expect(rejection.reason).toBeDefined();
  });

  it("rejects code:run when executionInProgress is true", async () => {
    const { server, room } = await setup();
    const downstreamHandler = vi.fn();

    server.io.on("connection", (socket) => {
      socket.on(SocketEvents.CODE_RUN, downstreamHandler);
    });

    const client = createTestClient(server.port, room.roomCode);
    clients.push(client);
    await waitForEvent(client, "connect");

    await room.edit((draft) => {
      draft.addUser("Alice", "peer", client.id as string);
      draft.problemId = "problem-1";
      draft.executionInProgress = true;
    });

    const rejectionPromise2 = waitForEvent<{ event: string; reason: string }>(
      client,
      SocketEvents.EVENT_REJECTED,
    );
    client.emit(SocketEvents.CODE_RUN);

    const rejection = await rejectionPromise2;

    expect(rejection.event).toBe(SocketEvents.CODE_RUN);
    expect(rejection.reason).toContain("progress");
    await new Promise((r) => setTimeout(r, 100));
    expect(downstreamHandler).not.toHaveBeenCalled();
  });

  it("rejects hint:request in interview mode", async () => {
    const { server, room } = await setup("interview");

    const client = createTestClient(server.port, room.roomCode);
    clients.push(client);
    await waitForEvent(client, "connect");

    await room.edit((draft) => {
      draft.addUser("Interviewer", "interviewer", client.id as string);
    });

    const rejectionPromise3 = waitForEvent<{ event: string; reason: string }>(
      client,
      SocketEvents.EVENT_REJECTED,
    );
    client.emit(SocketEvents.HINT_REQUEST);

    const rejection = await rejectionPromise3;

    expect(rejection.event).toBe(SocketEvents.HINT_REQUEST);
  });

  it("rejects hint:approve from the requester", async () => {
    const { server, room } = await setup();

    const requester = createTestClient(server.port, room.roomCode);
    clients.push(requester);
    await waitForEvent(requester, "connect");

    const approver = createTestClient(server.port, room.roomCode);
    clients.push(approver);
    await waitForEvent(approver, "connect");

    await room.edit((draft) => {
      const requesterUser = draft.addUser("Alice", "peer", requester.id as string);
      draft.addUser("Bob", "peer", approver.id as string);
      draft.pendingHintRequest = {
        requestedBy: requesterUser.id,
        requestedAt: new Date().toISOString(),
        requestId: "request-1",
        expiresAt: new Date(Date.now() + 30_000).toISOString(),
      };
    });

    const rejectionPromise4 = waitForEvent<{ event: string; reason: string }>(
      requester,
      SocketEvents.EVENT_REJECTED,
    );
    requester.emit(SocketEvents.HINT_APPROVE);

    const rejection = await rejectionPromise4;

    expect(rejection.event).toBe(SocketEvents.HINT_APPROVE);
    expect(rejection.reason).toContain("other participant");
  });

  it("rejects hint:deny from the requester", async () => {
    const { server, room } = await setup();

    const requester = createTestClient(server.port, room.roomCode);
    clients.push(requester);
    await waitForEvent(requester, "connect");

    const approver = createTestClient(server.port, room.roomCode);
    clients.push(approver);
    await waitForEvent(approver, "connect");

    await room.edit((draft) => {
      const requesterUser = draft.addUser("Alice", "peer", requester.id as string);
      draft.addUser("Bob", "peer", approver.id as string);
      draft.pendingHintRequest = {
        requestedBy: requesterUser.id,
        requestedAt: new Date().toISOString(),
        requestId: "request-1",
        expiresAt: new Date(Date.now() + 30_000).toISOString(),
      };
    });

    const rejectionPromise5 = waitForEvent<{ event: string; reason: string }>(
      requester,
      SocketEvents.EVENT_REJECTED,
    );
    requester.emit(SocketEvents.HINT_DENY);

    const rejection = await rejectionPromise5;

    expect(rejection.event).toBe(SocketEvents.HINT_DENY);
    expect(rejection.reason).toContain("other participant");
  });

  it("rejects problem:import while execution is in progress", async () => {
    const { server, room } = await setup();

    const client = createTestClient(server.port, room.roomCode);
    clients.push(client);
    await waitForEvent(client, "connect");

    await room.edit((draft) => {
      draft.addUser("Alice", "peer", client.id as string);
      draft.executionInProgress = true;
    });

    const rejectionPromise6 = waitForEvent<{ event: string; reason: string }>(
      client,
      SocketEvents.EVENT_REJECTED,
    );
    client.emit(SocketEvents.PROBLEM_IMPORT, {
      leetcodeUrl: "https://leetcode.com/problems/two-sum/",
    });

    const rejection = await rejectionPromise6;

    expect(rejection.event).toBe(SocketEvents.PROBLEM_IMPORT);
    expect(rejection.reason).toContain("running");
  });

  it("rejects problem:import while a hint is being delivered", async () => {
    const { server, room } = await setup();

    const client = createTestClient(server.port, room.roomCode);
    clients.push(client);
    await waitForEvent(client, "connect");

    await room.edit((draft) => {
      draft.addUser("Alice", "peer", client.id as string);
      draft.hintStreaming = true;
    });

    const rejectionPromise7 = waitForEvent<{ event: string; reason: string }>(
      client,
      SocketEvents.EVENT_REJECTED,
    );
    client.emit(SocketEvents.PROBLEM_IMPORT, {
      leetcodeUrl: "https://leetcode.com/problems/two-sum/",
    });

    const rejection = await rejectionPromise7;

    expect(rejection.event).toBe(SocketEvents.PROBLEM_IMPORT);
    expect(rejection.reason).toContain("hint");
  });
});
