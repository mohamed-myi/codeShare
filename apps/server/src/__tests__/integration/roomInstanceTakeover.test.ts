import { SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLogger } from "../../lib/logger.js";
import type { InstanceIdentity, InstanceLiveness } from "../../models/connectionOwner.js";
import { MemoryRoomStore } from "../../models/MemoryRoomStore.js";
import { setupSocketIO } from "../../ws/socketio.js";
import { createRoomHandle, type RoomHandle } from "../helpers/roomHandle.js";
import { nextJoinResult } from "../helpers/roomLifecycleTestHelper.js";
import { createTestClient, createTestServer, waitForEvent } from "../helpers/socketTestHelper.js";

const SELF = "instance-self";
const OTHER = "instance-other";
const logger = createLogger("silent");

interface StubInstance extends InstanceIdentity {
  beating: boolean;
  others: InstanceLiveness;
  liveness: ReturnType<typeof vi.fn<(id: string) => Promise<InstanceLiveness>>>;
}

function stubInstance(): StubInstance {
  const stub: StubInstance = {
    id: SELF,
    beating: true,
    others: "alive",
    isBeating: () => stub.beating,
    canBindUsers: () => stub.beating,
    liveness: vi.fn(async () => stub.others),
  };
  return stub;
}

describe("joins bind users to this instance and take seats from dead instances", () => {
  let store: MemoryRoomStore;
  let room: RoomHandle;
  let instance: StubInstance;
  let port = 0;
  let cleanup: (() => Promise<void>) | undefined;
  const clients: ClientSocket[] = [];

  beforeEach(async () => {
    store = new MemoryRoomStore();
    room = await createRoomHandle(store, "collaboration");
    instance = stubInstance();
    const server = await createTestServer();
    cleanup = server.cleanup;
    setupSocketIO(server.io, logger, { roomStore: store, instance });
    port = server.port;
  });

  afterEach(async () => {
    for (const client of clients) client.disconnect();
    clients.length = 0;
    await cleanup?.();
    cleanup = undefined;
  });

  async function connect(): Promise<ClientSocket> {
    const client = createTestClient(port, room.roomCode);
    clients.push(client);
    await waitForEvent(client, "connect");
    return client;
  }

  /** Alice is marked connected on a socket held by `owner`, as after that instance crashed. */
  async function seatAliceOn(owner: string): Promise<string> {
    return room.edit((draft) => {
      const user = draft.addUser("Alice", "peer", "socket-on-other-instance");
      draft.bindUserInstance(user.id, owner);
      return user.reconnectToken;
    });
  }

  async function reconnectAlice(token: string) {
    const client = await connect();
    const result = nextJoinResult(client);
    client.emit(SocketEvents.USER_JOIN, { displayName: "Alice", reconnectToken: token });
    return { client, result: await result };
  }

  it("binds a new user to this instance", async () => {
    const client = await connect();
    const result = nextJoinResult(client);
    client.emit(SocketEvents.USER_JOIN, { displayName: "Alice" });

    expect((await result).kind).toBe("joined");
    expect((await room.read()).users[0]?.connectedInstanceId).toBe(SELF);
    expect(instance.liveness).not.toHaveBeenCalled();
  });

  it("leaves a new user unbound until this instance's heartbeat lands", async () => {
    instance.beating = false;
    const client = await connect();
    const result = nextJoinResult(client);
    client.emit(SocketEvents.USER_JOIN, { displayName: "Alice" });

    expect((await result).kind).toBe("joined");
    expect((await room.read()).users[0]?.connectedInstanceId).toBeNull();
  });

  it("decides the binding after the liveness reads, right before the write", async () => {
    const token = await seatAliceOn(OTHER);
    instance.liveness.mockImplementation(async () => {
      // This instance's key ages past the binding margin while the join reads peers.
      instance.beating = false;
      return "dead";
    });

    const { result } = await reconnectAlice(token);

    expect(result.kind).toBe("joined");
    expect((await room.read()).users[0]).toMatchObject({
      connected: true,
      connectedInstanceId: null,
    });
  });

  it("takes the seat once the owning instance is dead", async () => {
    instance.others = "dead";
    const token = await seatAliceOn(OTHER);

    const { client, result } = await reconnectAlice(token);

    expect(result.kind).toBe("joined");
    expect(instance.liveness).toHaveBeenCalledWith(OTHER);
    expect((await room.read()).users).toEqual([
      expect.objectContaining({ socketId: client.id, connected: true, connectedInstanceId: SELF }),
    ]);
  });

  it.each<InstanceLiveness>([
    "alive",
    "unknown",
  ])("keeps the seat while the owning instance is %s", async (liveness) => {
    instance.others = liveness;
    const token = await seatAliceOn(OTHER);

    const { result } = await reconnectAlice(token);

    expect(result).toEqual({
      kind: "rejected",
      reason: "This session is already open in another tab.",
    });
    expect((await room.read()).users[0]).toMatchObject({
      socketId: "socket-on-other-instance",
      connectedInstanceId: OTHER,
    });
  });

  it("answers the join with an error when the liveness check fails", async () => {
    instance.liveness.mockRejectedValueOnce(new Error("heartbeat read failed"));
    const token = await seatAliceOn(OTHER);

    const { result } = await reconnectAlice(token);

    expect(result.kind).toBe("rejected");
    expect((await room.read()).users[0]?.connectedInstanceId).toBe(OTHER);
  });
});
