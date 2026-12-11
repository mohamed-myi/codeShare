import { type APIRequestContext, expect } from "@playwright/test";
import {
  createTestClient,
  waitForEvent,
} from "../../apps/server/src/__tests__/helpers/socketTestHelper";
import { SocketEvents } from "../../packages/shared/src/events";
import { clientOrigin, serverUrl } from "./app";

export type RoomSocket = ReturnType<typeof createTestClient>;

export async function createRoomViaApi(
  request: APIRequestContext,
  displayName: string,
): Promise<string> {
  const response = await request.post(`${serverUrl}/api/rooms`, {
    data: {
      mode: "collaboration",
      displayName,
    },
  });
  expect(response.ok()).toBeTruthy();
  const payload = (await response.json()) as { roomCode: string };
  return payload.roomCode;
}

/**
 * Joins a room from Node with a forwarded client IP.
 * Browsers don't send extra headers on WebSocket handshakes, so per-IP limits need this.
 */
export async function connectRoomClient(
  roomCode: string,
  displayName: string,
  forwardedIp: string,
): Promise<RoomSocket> {
  const socket = createTestClient(Number(new URL(serverUrl).port), roomCode, {
    autoConnect: false,
    extraHeaders: {
      origin: clientOrigin,
      "x-forwarded-for": forwardedIp,
    },
  });

  try {
    const connected = waitForEvent(socket, "connect", 5_000);
    socket.connect();
    await connected;
    const joined = waitForEvent(socket, SocketEvents.USER_JOINED, 5_000);
    socket.emit(SocketEvents.USER_JOIN, { displayName });
    await joined;
    return socket;
  } catch (error) {
    socket.disconnect();
    throw error;
  }
}

export function waitForImportStatus(socket: RoomSocket) {
  return waitForEvent<{ status: string; message?: string }>(
    socket,
    SocketEvents.PROBLEM_IMPORT_STATUS,
    {
      timeoutMs: 10_000,
      accept: (payload) => payload.status !== "scraping",
    },
  );
}
