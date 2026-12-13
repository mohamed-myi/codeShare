// a04-presence-client: a departed user leaves the header, and the waiting banner shows only
// while no partner holds a seat (AC-M13a, AC-M13b, AC-M13c, AC-L27).
import type { RoomUser } from "@codeshare/shared";
import { screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import type { Socket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoomSocketHandlers, isOwnJoinComplete } from "../providers/roomSocketBindings.ts";
import type { ClientRoomState } from "../reducers/roomReducer.ts";
import { renderWithRoute } from "./utils/render-with-router.tsx";
import { joinedAt, setupOrderedRoom, syncAt } from "./utils/roomOrderFixtures.ts";

const mocks = vi.hoisted(() => ({
  room: { state: null as unknown as ClientRoomState, dispatch: () => {} },
  socket: {
    socket: null,
    connected: true,
    connectionError: null as string | null,
  },
  passThrough: ({ children }: { children: ReactNode }) => children,
}));

vi.mock("../hooks/useRoom.ts", () => ({ useRoom: () => mocks.room }));
vi.mock("../hooks/useSocket.ts", () => ({ useSocket: () => mocks.socket }));
vi.mock("../providers/SocketProvider.tsx", () => ({
  SocketProvider: mocks.passThrough,
  useSocketContext: () => mocks.socket,
}));
vi.mock("../providers/RoomProvider.tsx", () => ({ RoomProvider: mocks.passThrough }));
vi.mock("../providers/YjsProvider.tsx", () => ({ YjsProvider: mocks.passThrough }));

import { RoomSessionPage } from "../pages/RoomSessionPage.tsx";

const ALICE: RoomUser = { id: "user-1", displayName: "Alice", role: "peer", connected: true };
const BOB: RoomUser = { id: "user-2", displayName: "Bob", role: "peer", connected: true };

function departure(stateVersion?: number) {
  return {
    userId: BOB.id,
    displayName: BOB.displayName,
    ...(stateVersion === undefined ? {} : { stateVersion }),
  };
}

/** Alice's page with Bob seated, both listed at version 5. */
function roomWithPartner() {
  const room = setupOrderedRoom();
  room.handlers.onUserJoined(joinedAt(4, true));
  room.handlers.onRoomSync(syncAt(5, { users: [ALICE, BOB] }));
  return room;
}

const userIds = (state: ClientRoomState) => state.users.map((u) => u.id);

describe("user:departed in the client state (AC-M13a, AC-M13b)", () => {
  it("removes the departed person", () => {
    const { handlers, state } = roomWithPartner();

    handlers.onUserDeparted(departure(6));

    expect(userIds(state())).toEqual([ALICE.id]);
  });

  it("lists a person who comes back after a departure once", () => {
    const { handlers, state } = roomWithPartner();
    handlers.onUserDeparted(departure(6));

    handlers.onUserJoined({ ...joinedAt(7, false), userId: BOB.id });

    expect(userIds(state())).toEqual([ALICE.id, BOB.id]);
    expect(state().users.filter((u) => u.connected)).toHaveLength(2);
  });

  it("doesn't remove a person that a newer event added again with the same id", () => {
    const { handlers, state } = roomWithPartner();
    handlers.onUserJoined({ ...joinedAt(8, false), userId: BOB.id });

    handlers.onUserDeparted(departure(6));

    expect(userIds(state())).toEqual([ALICE.id, BOB.id]);
  });

  it("doesn't bring the person back on a room sync older than the departure", () => {
    const { handlers, state } = roomWithPartner();
    handlers.onUserDeparted(departure(7));

    handlers.onRoomSync(syncAt(6, { users: [ALICE, BOB] }));

    expect(userIds(state())).toEqual([ALICE.id]);
  });

  it("removes the person when the departure has no version", () => {
    const { handlers, state } = roomWithPartner();

    handlers.onUserDeparted(departure());

    expect(userIds(state())).toEqual([ALICE.id]);
  });

  it("keeps a partner who disconnected without leaving, marked offline (AC-M13c)", () => {
    const { handlers, state } = roomWithPartner();

    handlers.onUserLeft({ userId: BOB.id, stateVersion: 6 } as never);

    expect(state().users).toEqual([ALICE, { ...BOB, connected: false }]);
  });
});

function renderRoom(users: RoomUser[]) {
  mocks.room.state = {
    ...setupOrderedRoom().state(),
    roomCode: "abc-xyz",
    currentUserId: ALICE.id,
    users,
  };
  return renderWithRoute(<RoomSessionPage />, {
    path: "/room/:roomCode/session",
    initialEntry: "/room/abc-xyz/session",
  });
}

describe("waiting banner and presence in the header (AC-L27, AC-M13a, AC-M13c)", () => {
  beforeEach(() => {
    sessionStorage.setItem("displayName", "Alice");
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        matches: query.includes("min-width"),
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );
  });

  afterEach(() => {
    sessionStorage.clear();
    vi.unstubAllGlobals();
  });

  it("shows the waiting banner with 1 person in the room", () => {
    renderRoom([ALICE]);

    expect(screen.getByTestId("waiting-banner")).toBeInTheDocument();
  });

  it("hides the waiting banner while the partner is seated but offline", () => {
    renderRoom([ALICE, { ...BOB, connected: false }]);

    expect(screen.queryByTestId("waiting-banner")).toBeNull();
    const header = screen.getByTestId("room-header");
    expect(within(header).getByLabelText("Bob offline")).toBeInTheDocument();
  });

  it("shows the waiting banner again and stops listing the partner after a departure", () => {
    const room = roomWithPartner();
    room.handlers.onUserLeft({ userId: BOB.id, stateVersion: 6 } as never);
    room.handlers.onUserDeparted(departure(7));

    renderRoom(room.state().users);

    expect(screen.getByTestId("waiting-banner")).toBeInTheDocument();
    const header = screen.getByTestId("room-header");
    expect(within(header).queryByText("Bob")).toBeNull();
    expect(within(header).queryByLabelText(/^Bob /)).toBeNull();
  });
});

describe("own join completion, which a refused leave reads (AC-XA7)", () => {
  it("is complete after the own user:joined and not after a disconnect", () => {
    const socket = { id: "socket-1", connected: true, emit: vi.fn() } as unknown as Socket;
    const handlers = createRoomSocketHandlers({
      dispatch: vi.fn(),
      logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
      roomCode: "abc-xyz",
      socket,
      logSessionPersistFailure: vi.fn(),
    });
    expect(isOwnJoinComplete(socket)).toBe(false);

    handlers.onUserJoined({ ...joinedAt(3, false), userId: BOB.id });
    expect(isOwnJoinComplete(socket)).toBe(false);

    handlers.onUserJoined(joinedAt(4, true));
    expect(isOwnJoinComplete(socket)).toBe(true);

    handlers.onDisconnect();
    expect(isOwnJoinComplete(socket)).toBe(false);
  });
});
