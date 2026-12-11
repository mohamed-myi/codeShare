import { type EventRejectedPayload, SocketEvents } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createTestClient,
  createTestServer,
  waitForEvent,
} from "../../__tests__/helpers/socketTestHelper.js";
import { closeRoomSockets, ROOM_CLOSED_REASON } from "../roomClosedSockets.js";

describe("closeRoomSockets", () => {
  let server: Awaited<ReturnType<typeof createTestServer>>;
  const clients: ClientSocket[] = [];

  beforeEach(async () => {
    server = await createTestServer();
    server.io.on("connection", (socket) => {
      void socket.join(socket.handshake.query.roomCode as string);
    });
  });

  afterEach(async () => {
    for (const client of clients.splice(0)) client.disconnect();
    await server.cleanup();
  });

  async function connect(roomCode: string): Promise<ClientSocket> {
    const client = createTestClient(server.port, roomCode);
    clients.push(client);
    await waitForEvent(client, "connect");
    return client;
  }

  it("tells the room's sockets it closed, then disconnects them", async () => {
    const inRoom = await connect("abc-def");
    const elsewhere = await connect("ghi-jkm");
    const rejected = waitForEvent<EventRejectedPayload>(inRoom, SocketEvents.EVENT_REJECTED);
    const disconnected = new Promise<string>((resolve) => inRoom.once("disconnect", resolve));

    closeRoomSockets(server.io, "abc-def");

    await expect(rejected).resolves.toEqual({
      event: SocketEvents.USER_JOIN,
      reason: ROOM_CLOSED_REASON,
    });
    await expect(disconnected).resolves.toBe("io server disconnect");
    expect(elsewhere.connected).toBe(true);
  });
});
