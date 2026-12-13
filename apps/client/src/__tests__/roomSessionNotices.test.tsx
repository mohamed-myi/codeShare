import { screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ClientRoomState, initialRoomState } from "../reducers/roomReducer.ts";
import { renderWithRoute } from "./utils/render-with-router.tsx";

// AC-F56: the room's error banner becomes an alert notice; the waiting banner stays a banner.

const mocks = vi.hoisted(() => ({
  room: { state: null as unknown as ClientRoomState, dispatch: () => {} },
  socket: { socket: null, connected: true, connectionError: null as string | null },
  passThrough: ({ children }: { children: ReactNode }) => children,
}));

vi.mock("../hooks/useRoom.ts", () => ({ useRoom: () => mocks.room }));
vi.mock("../hooks/useSocket.ts", () => ({ useSocket: () => mocks.socket }));
vi.mock("../providers/SocketProvider.tsx", () => ({ SocketProvider: mocks.passThrough }));
vi.mock("../providers/RoomProvider.tsx", () => ({ RoomProvider: mocks.passThrough }));
vi.mock("../providers/YjsProvider.tsx", () => ({ YjsProvider: mocks.passThrough }));

import { RoomSessionPage } from "../pages/RoomSessionPage.tsx";

function renderSession(
  state: Partial<ClientRoomState>,
  socket: { connected?: boolean; connectionError?: string | null } = {},
) {
  mocks.room.state = { ...initialRoomState, roomCode: "abc-xyz", ...state };
  mocks.socket.connected = socket.connected ?? true;
  mocks.socket.connectionError = socket.connectionError ?? null;
  return renderWithRoute(<RoomSessionPage />, {
    path: "/room/:roomCode/session",
    initialEntry: "/room/abc-xyz/session",
  });
}

/** Tests run without CSS, so the overlay is checked by its positioning class. */
function isInOverlay(element: HTMLElement) {
  let node: HTMLElement | null = element;
  while (node) {
    if (node.classList.contains("fixed") || node.classList.contains("absolute")) return true;
    node = node.parentElement;
  }
  return false;
}

function alertWith(text: string) {
  const element = screen.getByText(text, { exact: false });
  const region = element.closest('[role="alert"]');
  expect(region).not.toBeNull();
  return element;
}

const TWO_USERS = [
  { id: "u1", displayName: "Alice", role: "peer", connected: true },
  { id: "u2", displayName: "Bob", role: "peer", connected: true },
] as ClientRoomState["users"];

describe("room session notices", () => {
  beforeEach(() => {
    sessionStorage.setItem("displayName", "Alice");
  });

  afterEach(() => {
    sessionStorage.clear();
  });

  it("shows a room error as an alert notice in the overlay, not in the page flow", () => {
    renderSession({ lastError: "Room not found.", users: TWO_USERS });

    const text = alertWith("Room not found.");
    expect(isInOverlay(text)).toBe(true);
  });

  it("shows a connection error as an alert notice in the overlay", () => {
    renderSession({ users: TWO_USERS }, { connectionError: "Could not reach the server." });

    const text = alertWith("Could not reach the server.");
    expect(isInOverlay(text)).toBe(true);
  });

  it("puts the Reload action on the error notice once the join retries run out", () => {
    const reason = "This session is already open in another tab.";
    renderSession({ isReloadNeeded: true, lastError: reason, users: TWO_USERS });

    const text = alertWith(reason);
    expect(isInOverlay(text)).toBe(true);
    const button = screen.getByRole("button", { name: "Reload" });
    expect(isInOverlay(button)).toBe(true);
  });

  it("keeps the waiting banner as a banner in the page while an error shows as a notice", () => {
    renderSession({ lastError: "Room not found.", users: [TWO_USERS[0]] });

    const waiting = screen.getByTestId("waiting-banner");
    expect(isInOverlay(waiting)).toBe(false);
    expect(screen.getByRole("main")).toContainElement(waiting);
    expect(isInOverlay(alertWith("Room not found."))).toBe(true);
  });
});
