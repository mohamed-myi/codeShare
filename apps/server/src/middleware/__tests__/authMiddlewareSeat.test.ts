import { SocketEvents } from "@codeshare/shared";
import type { Socket } from "socket.io";
import { describe, expect, it, vi } from "vitest";
import { createCapturingLogger } from "../../__tests__/helpers/logCaptureHelper.js";
import { createAuthMiddleware, SEAT_RELEASED_MESSAGE } from "../authMiddleware.js";

const ROOM = "abc-xyz";
const SELF = "instance-self";

function seatedSocket(rooms: string[] = [ROOM]) {
  const close = vi.fn();
  const socket = {
    id: "sock-1",
    data: { roomCode: ROOM },
    rooms: new Set(["sock-1", ...rooms]),
    conn: { close },
    emit: vi.fn(),
  } as unknown as Socket;
  return { socket, close };
}

function roomWith(users: Array<Record<string, unknown>>) {
  return {
    mode: "collaboration" as const,
    users,
    pendingHintRequest: null,
    canExecute: () => ({ allowed: true }),
    canSwitchProblem: () => ({ allowed: true }),
  };
}

async function send(users: Array<Record<string, unknown>>, rooms?: string[]) {
  const logs = createCapturingLogger();
  const store = { get: vi.fn().mockResolvedValue(roomWith(users)) };
  const { socket, close } = seatedSocket(rooms);
  const next = vi.fn();
  await createAuthMiddleware(store, { logger: logs.logger, instanceId: SELF })(socket)(
    [SocketEvents.CODE_RUN],
    next,
  );
  return { socket, close, next, logs };
}

const seated = { id: "u1", socketId: "sock-1", role: "peer", connected: true };

describe("auth middleware for a socket that lost its seat", () => {
  it("tells a seated socket with no user record why, and closes its transport to reconnect", async () => {
    const { socket, close, next, logs } = await send([]);

    expect(socket.emit).toHaveBeenCalledWith(SocketEvents.EVENT_REJECTED, {
      event: SocketEvents.CODE_RUN,
      reason: SEAT_RELEASED_MESSAGE,
    });
    expect(close).toHaveBeenCalledTimes(1);
    expect(next).not.toHaveBeenCalled();
    expect(logs.byEvent("socket_event_rejected")).toEqual([
      expect.objectContaining({ reason: "seat_released", socket_id: "sock-1" }),
    ]);
  });

  it("closes the transport when the record is bound to another instance", async () => {
    const { close, next } = await send([{ ...seated, connectedInstanceId: "instance-other" }]);

    expect(close).toHaveBeenCalledTimes(1);
    expect(next).not.toHaveBeenCalled();
  });

  it("keeps a socket that hasn't joined its room on the silent path", async () => {
    const { socket, close, next } = await send([], []);

    expect(close).not.toHaveBeenCalled();
    expect(socket.emit).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(expect.any(Error));
  });

  it.each([
    SELF,
    null,
  ])("passes a seated socket whose record is bound to %s", async (connectedInstanceId) => {
    const { close, next } = await send([{ ...seated, connectedInstanceId }]);

    expect(close).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith();
  });
});
