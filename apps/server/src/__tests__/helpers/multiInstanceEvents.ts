import { SocketEvents, type UserJoinedPayload } from "@codeshare/shared";
import type { Socket as ClientSocket } from "socket.io-client";
import type { TestInstance } from "./multiInstanceFixture.js";
import { type JoinResult, nextJoinResult } from "./roomLifecycleTestHelper.js";

// Sent after the events under test; Redis keeps each publisher's order, so it arrives last.
const BARRIER = "test:barrier";

/** Records every payload of one event from now on. */
export function collectEvents(
  client: { on(event: string, listener: (payload: unknown) => void): unknown },
  event: string,
): unknown[] {
  const seen: unknown[] = [];
  client.on(event, (payload) => seen.push(payload));
  return seen;
}

/** Resolves once a marker from each instance reaches the client, after their earlier events. */
export async function barrier(
  client: ClientSocket,
  roomCode: string,
  from: readonly TestInstance[],
): Promise<void> {
  let seen = 0;
  const done = new Promise<void>((resolve) => {
    const onMarker = () => {
      seen += 1;
      if (seen < from.length) return;
      client.off(BARRIER, onMarker);
      resolve();
    };
    client.on(BARRIER, onMarker);
  });
  for (const instance of from) instance.io.to(roomCode).emit(BARRIER);
  await done;
}

export function joinedPayload(joined: { result: JoinResult }): UserJoinedPayload {
  const { result } = joined;
  if (result.kind !== "joined") throw new Error(`not joined: ${result.kind}`);
  return result.payload;
}

export function joinedToken(joined: { result: JoinResult }): string {
  const token = joinedPayload(joined).reconnectToken;
  if (!token) throw new Error("no reconnect token");
  return token;
}

/**
 * Joins on every connect with the latest reconnect token, like the app's client.
 * Returns each connect's join result in order.
 */
export function rejoinOnConnect(client: ClientSocket, displayName: string): Promise<JoinResult>[] {
  const joins: Promise<JoinResult>[] = [];
  let token: string | undefined;
  client.on("connect", () => {
    const result = nextJoinResult(client).then((joined) => {
      if (joined.kind === "joined") token = joined.payload.reconnectToken ?? token;
      return joined;
    });
    joins.push(result);
    client.emit(SocketEvents.USER_JOIN, { displayName, reconnectToken: token });
  });
  return joins;
}
