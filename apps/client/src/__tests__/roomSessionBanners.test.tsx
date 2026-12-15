import { screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ClientRoomState, initialRoomState } from "../reducers/roomReducer.ts";
import { renderWithRoute } from "./utils/render-with-router.tsx";

const mocks = vi.hoisted(() => ({
  room: { state: null as unknown as ClientRoomState },
  socket: { connected: true, connectionError: null as string | null },
  passThrough: ({ children }: { children: ReactNode }) => children,
}));

vi.mock("../hooks/useRoom.ts", () => ({ useRoom: () => mocks.room }));
vi.mock("../hooks/useSocket.ts", () => ({ useSocket: () => mocks.socket }));
vi.mock("../providers/SocketProvider.tsx", () => ({ SocketProvider: mocks.passThrough }));
vi.mock("../providers/RoomProvider.tsx", () => ({ RoomProvider: mocks.passThrough }));
vi.mock("../providers/YjsProvider.tsx", () => ({ YjsProvider: mocks.passThrough }));

import { RoomSessionPage } from "../pages/RoomSessionPage.tsx";

const CLOSED_REASON = "This room has closed.";

function renderSession(state: Partial<ClientRoomState>, socket: { connected: boolean }) {
  mocks.room.state = { ...initialRoomState, roomCode: "abc-xyz", ...state };
  mocks.socket.connected = socket.connected;
  return renderWithRoute(<RoomSessionPage />, {
    path: "/room/:roomCode/session",
    initialEntry: "/room/abc-xyz/session",
  });
}

describe("room session banners", () => {
  beforeEach(() => {
    sessionStorage.setItem("displayName", "Alice");
  });

  afterEach(() => {
    sessionStorage.clear();
  });

  it("shows a closed room's message with a link home in place of the reconnecting banner", () => {
    renderSession({ roomClosed: true, lastError: CLOSED_REASON }, { connected: false });

    const closed = screen.getByTestId("room-closed-banner");
    expect(closed).toHaveClass("border-[var(--color-border-section)]");
    expect(closed).toHaveTextContent(CLOSED_REASON);
    expect(screen.getByRole("link", { name: "Back to home" })).toHaveAttribute("href", "/");
    expect(screen.queryByText(/Reconnecting/)).not.toBeInTheDocument();
    expect(screen.queryByTestId("room-error-notice")).not.toBeInTheDocument();
    expect(screen.queryByTestId("waiting-banner")).not.toBeInTheDocument();
  });

  it("shows the reconnecting banner while a held seat's join is retried", () => {
    renderSession({ isRejoining: true }, { connected: true });

    expect(screen.getByTestId("reconnecting-banner")).toBeInTheDocument();
    expect(screen.getByTestId("reconnecting-banner")).toHaveClass(
      "border-[var(--color-border-section)]",
    );
    expect(screen.queryByTestId("room-error-notice")).not.toBeInTheDocument();
  });

  it("offers a reload with the refusal once the join retries run out", () => {
    const reason = "This session is already open in another tab.";
    renderSession({ isReloadNeeded: true, lastError: reason }, { connected: true });

    expect(screen.getByTestId("room-error-notice")).toHaveTextContent(reason);
    expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument();
    expect(screen.queryByTestId("reconnecting-banner")).not.toBeInTheDocument();
  });

  it("offers no reload for other errors", () => {
    renderSession({ lastError: "Room not found." }, { connected: true });

    expect(screen.queryByRole("button", { name: "Reload" })).not.toBeInTheDocument();
  });

  it("keeps the reconnecting banner while an open room's socket is down", () => {
    renderSession({ roomClosed: false }, { connected: false });

    expect(screen.getByTestId("reconnecting-banner")).toBeInTheDocument();
    expect(screen.getByTestId("reconnecting-banner")).toHaveClass(
      "border-[var(--color-border-section)]",
    );
    expect(screen.getByText("Reconnecting...")).toBeInTheDocument();
    expect(screen.queryByTestId("room-closed-banner")).not.toBeInTheDocument();
  });
});
