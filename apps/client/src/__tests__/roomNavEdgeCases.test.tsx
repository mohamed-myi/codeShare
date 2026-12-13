// Edge cases for the room header's leave flow and phone menu (t12-room-nav).

import { SocketEvents } from "@codeshare/shared";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Header } from "../components/Header.tsx";

const mocks = vi.hoisted(() => {
  const emitted: string[] = [];
  const state = { ackCallback: null as null | ((...args: unknown[]) => void) };
  const socket = {
    timeout: (_ms: number) => ({
      emit: (event: string, callback: (...args: unknown[]) => void) => {
        emitted.push(event);
        state.ackCallback = callback;
      },
    }),
  };
  return { emitted, state, socket: { socket, connected: true, connectionError: null } };
});

vi.mock("../providers/SocketProvider.tsx", () => ({ useSocketContext: () => mocks.socket }));

function setPhone(isPhone: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: isPhone && query.includes("max-width"),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
}

function renderHeader(isProblemPicked = false) {
  return render(
    <MemoryRouter initialEntries={["/room/abc-xyz/session"]}>
      <Routes>
        <Route path="/" element={<div data-testid="home-page" />} />
        <Route
          path="/room/:roomCode/session"
          element={
            <Header
              roomCode="abc-xyz"
              mode="collaboration"
              users={[]}
              connected={true}
              isProblemPicked={isProblemPicked}
            />
          }
        />
      </Routes>
    </MemoryRouter>,
  );
}

function confirmLeave() {
  const dialog = screen.getByRole("dialog", { name: "Leave this room?" });
  return within(dialog).getByRole("button", { name: "Leave" });
}

beforeEach(() => {
  mocks.emitted.length = 0;
  mocks.state.ackCallback = null;
  mocks.socket.connected = true;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("leave flow", () => {
  it("stays in the room until the server acks the leave", async () => {
    setPhone(false);
    const user = userEvent.setup();
    renderHeader();

    await user.click(screen.getByRole("button", { name: "Leave room" }));
    await user.click(confirmLeave());

    expect(mocks.emitted).toEqual([SocketEvents.ROOM_LEAVE]);
    expect(screen.queryByTestId("home-page")).toBeNull();

    mocks.state.ackCallback?.(null, { ok: true });
    await waitFor(() => expect(screen.getByTestId("home-page")).toBeInTheDocument());
  });

  it("still goes Home when the leave ack times out", async () => {
    setPhone(false);
    const user = userEvent.setup();
    renderHeader();

    await user.click(screen.getByRole("button", { name: "Leave room" }));
    await user.click(confirmLeave());
    mocks.state.ackCallback?.(new Error("operation has timed out"));

    await waitFor(() => expect(screen.getByTestId("home-page")).toBeInTheDocument());
  });

  it("goes Home without emitting when the socket is disconnected", async () => {
    setPhone(false);
    mocks.socket.connected = false;
    const user = userEvent.setup();
    renderHeader();

    await user.click(screen.getByRole("button", { name: "Leave room" }));
    await user.click(confirmLeave());

    await waitFor(() => expect(screen.getByTestId("home-page")).toBeInTheDocument());
    expect(mocks.emitted).toEqual([]);
  });
});

describe("phone menu", () => {
  it("leaves out Back to Solver before a problem is picked", async () => {
    setPhone(true);
    const user = userEvent.setup();
    renderHeader(false);

    await user.click(screen.getByRole("button", { name: "Room menu" }));

    expect(screen.getByRole("menuitem", { name: "Leave room" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Back to Solver" })).toBeNull();
  });

  it("lists Back to Solver once a problem is picked", async () => {
    setPhone(true);
    const user = userEvent.setup();
    renderHeader(true);

    await user.click(screen.getByRole("button", { name: "Room menu" }));

    expect(screen.getByRole("menuitem", { name: "Back to Solver" })).toBeInTheDocument();
  });

  it("focuses the first item on open, moves with arrows, and Escape returns focus", async () => {
    setPhone(true);
    const user = userEvent.setup();
    renderHeader(true);
    const menuButton = screen.getByRole("button", { name: "Room menu" });

    await user.click(menuButton);
    expect(menuButton).toHaveAttribute("aria-expanded", "true");
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Back to Solver" }));
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Leave room" }));

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(menuButton);
  });

  it("returns focus to the menu button when the leave confirm is cancelled", async () => {
    setPhone(true);
    const user = userEvent.setup();
    renderHeader();
    const menuButton = screen.getByRole("button", { name: "Room menu" });

    await user.click(menuButton);
    await user.click(screen.getByRole("menuitem", { name: "Leave room" }));
    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(menuButton);
    expect(mocks.emitted).toEqual([]);
  });

  it("closes on a click outside", async () => {
    setPhone(true);
    const user = userEvent.setup();
    renderHeader();

    await user.click(screen.getByRole("button", { name: "Room menu" }));
    await user.click(document.body);

    expect(screen.queryByRole("menu")).toBeNull();
  });
});
