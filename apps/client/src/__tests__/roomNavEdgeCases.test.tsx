// Edge cases for the room header's leave flow and phone menu (t12-room-nav).

import { SocketEvents } from "@codeshare/shared";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Header } from "../components/Header.tsx";
import { NoticeProvider } from "../providers/NoticeProvider.tsx";
import { isOwnJoinComplete } from "../providers/roomSocketBindings.ts";

const mocks = vi.hoisted(() => {
  const emitted: string[] = [];
  const state = { ackCallback: null as null | ((...args: unknown[]) => void) };
  const reconnection: boolean[] = [];
  const socket = {
    id: "socket-1",
    connected: true,
    io: {
      reconnection: (value: boolean) => {
        reconnection.push(value);
      },
    },
    connect: () => {
      emitted.push("connect()");
    },
    // A plain emit: the join the page sends again after a refused leave.
    emit: (event: string) => {
      emitted.push(event);
    },
    timeout: (_ms: number) => ({
      emit: (event: string, callback: (...args: unknown[]) => void) => {
        emitted.push(event);
        state.ackCallback = callback;
      },
    }),
  };
  return {
    emitted,
    state,
    reconnection,
    socket: { socket, connected: true, connectionError: null },
  };
});

vi.mock("../providers/SocketProvider.tsx", () => ({ useSocketContext: () => mocks.socket }));
vi.mock("../providers/roomSocketBindings.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../providers/roomSocketBindings.ts")>()),
  isOwnJoinComplete: vi.fn(() => true),
}));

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
    <NoticeProvider>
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
      </MemoryRouter>
    </NoticeProvider>,
  );
}

function confirmLeave() {
  const dialog = screen.getByRole("dialog", { name: "Leave this room?" });
  return within(dialog).getByRole("button", { name: "Leave" });
}

beforeEach(() => {
  mocks.emitted.length = 0;
  mocks.reconnection.length = 0;
  mocks.state.ackCallback = null;
  mocks.socket.connected = true;
  mocks.socket.socket.connected = true;
  vi.mocked(isOwnJoinComplete).mockReturnValue(true);
  sessionStorage.setItem("displayName", "Alice");
  for (const code of ["abc-xyz", "def-ghi"]) {
    sessionStorage.setItem(`reconnectToken:${code}`, "token");
    sessionStorage.setItem(`yjsToken:${code}`, "yjs");
  }
});

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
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
    expect(sessionStorage.getItem("reconnectToken:abc-xyz")).toBeNull();
    expect(sessionStorage.getItem("yjsToken:abc-xyz")).toBeNull();
    expect(sessionStorage.getItem("reconnectToken:def-ghi")).toBe("token");
    expect(sessionStorage.getItem("yjsToken:def-ghi")).toBe("yjs");
    await waitFor(() => expect(screen.getByTestId("home-page")).toBeInTheDocument());
  });

  it("still goes Home when the leave ack times out", async () => {
    setPhone(false);
    const user = userEvent.setup();
    renderHeader();

    await user.click(screen.getByRole("button", { name: "Leave room" }));
    await user.click(confirmLeave());
    mocks.state.ackCallback?.(new Error("operation has timed out"));
    expect(sessionStorage.getItem("reconnectToken:abc-xyz")).toBe("token");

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
    expect(sessionStorage.getItem("reconnectToken:abc-xyz")).toBe("token");
  });
});

describe("leave ack (AC-H2i, AC-XA7)", () => {
  async function pressLeave() {
    setPhone(false);
    const user = userEvent.setup();
    renderHeader();
    await user.click(screen.getByRole("button", { name: "Leave room" }));
    await user.click(confirmLeave());
    return user;
  }

  it("turns reconnection off while the leave waits for its answer", async () => {
    await pressLeave();

    expect(mocks.reconnection).toEqual([false]);
  });

  it("stays in the room with an alert after { ok: false }, and Leave room works again", async () => {
    const user = await pressLeave();

    mocks.state.ackCallback?.(null, { ok: false });
    expect(sessionStorage.getItem("reconnectToken:abc-xyz")).toBe("token");

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't leave the room. Try again.",
    );
    expect(screen.queryByTestId("home-page")).toBeNull();
    expect(mocks.reconnection).toEqual([false, true]);
    // The page's own join had completed, so nothing is sent again.
    expect(mocks.emitted).toEqual([SocketEvents.ROOM_LEAVE]);

    await user.click(screen.getByRole("button", { name: "Leave room" }));
    await user.click(confirmLeave());
    expect(mocks.emitted).toEqual([SocketEvents.ROOM_LEAVE, SocketEvents.ROOM_LEAVE]);
    mocks.state.ackCallback?.(null, { ok: true });
    expect(sessionStorage.getItem("reconnectToken:abc-xyz")).toBeNull();
    expect(sessionStorage.getItem("yjsToken:abc-xyz")).toBeNull();
    expect(sessionStorage.getItem("reconnectToken:def-ghi")).toBe("token");
    expect(sessionStorage.getItem("yjsToken:def-ghi")).toBe("yjs");
    await waitFor(() => expect(screen.getByTestId("home-page")).toBeInTheDocument());
  });

  it("sends the join again after { ok: false } when the page's own join hadn't completed", async () => {
    // The join sent after a reconnect reached the server after the leave mark and was dropped.
    vi.mocked(isOwnJoinComplete).mockReturnValue(false);
    await pressLeave();

    mocks.state.ackCallback?.(null, { ok: false });
    expect(sessionStorage.getItem("reconnectToken:abc-xyz")).toBe("token");

    await screen.findByRole("alert");
    expect(mocks.emitted).toEqual([SocketEvents.ROOM_LEAVE, SocketEvents.USER_JOIN]);
  });

  it("goes Home on an answer it can't read", async () => {
    await pressLeave();

    mocks.state.ackCallback?.(null, "nonsense");

    await waitFor(() => expect(screen.getByTestId("home-page")).toBeInTheDocument());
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
    expect(sessionStorage.getItem("reconnectToken:abc-xyz")).toBe("token");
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
