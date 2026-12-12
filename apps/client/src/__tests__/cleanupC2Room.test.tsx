// Cleanup group c2: the room shell. The room state runs through the real reducer, so a
// dispatch from the page changes what renders.
import { SocketEvents } from "@codeshare/shared";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Dispatch, ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClientRoomState, RoomAction } from "../reducers/roomReducer.ts";

const mocks = vi.hoisted(() => {
  const calls: { event: string; args: unknown[] }[] = [];
  const socket = {
    id: "socket-1",
    connected: true,
    emit: (event: string, ...args: unknown[]) => {
      calls.push({ event, args });
      return socket;
    },
    on: () => socket,
    off: () => socket,
  };
  return {
    calls,
    initialState: {} as Partial<ClientRoomState>,
    dispatch: null as Dispatch<RoomAction> | null,
    socket: { socket, connected: true, connectionError: null as string | null },
    passThrough: ({ children }: { children: ReactNode }) => children,
  };
});

vi.mock("../hooks/useSocket.ts", () => ({ useSocket: () => mocks.socket }));
vi.mock("../providers/SocketProvider.tsx", () => ({
  SocketProvider: mocks.passThrough,
  useSocketContext: () => mocks.socket,
}));
vi.mock("../providers/YjsProvider.tsx", () => ({ YjsProvider: mocks.passThrough }));
vi.mock("../providers/RoomProvider.tsx", async () => {
  const { createContext, createElement, useReducer } = await import("react");
  const { initialRoomState, roomReducer } = await import("../reducers/roomReducer.ts");
  const RoomContext = createContext<unknown>(null);
  function RoomProvider({ children }: { children: ReactNode }) {
    const [state, dispatch] = useReducer(roomReducer, {
      ...initialRoomState,
      ...mocks.initialState,
    });
    mocks.dispatch = dispatch;
    return createElement(RoomContext.Provider, { value: { state, dispatch } }, children);
  }
  return { RoomContext, RoomProvider };
});

import { RoomSessionPage } from "../pages/RoomSessionPage.tsx";

function setViewportWidth(width: number): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => {
      const max = /max-width:\s*(\d+)px/.exec(query);
      return {
        matches: max ? width <= Number(max[1]) : false,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(() => false),
      };
    }),
  );
}

const PAIR = [
  { id: "u1", displayName: "Ivy", role: "interviewer", connected: true },
  { id: "u2", displayName: "Cal", role: "candidate", connected: true },
] as ClientRoomState["users"];

const running: Partial<ClientRoomState> = {
  roomCode: "abc-xyz",
  mode: "interview",
  users: PAIR,
  currentUserId: "u1",
  interviewStartedAt: "2026-12-12T10:00:00.000Z",
  interviewEndedAt: null,
  interviewTargetMinutes: null,
  interviewElapsedMs: 60_000,
  interviewerEnabled: false,
  problemId: "p1",
};

function renderRoom(state: Partial<ClientRoomState>, entry = "/room/abc-xyz/session/solve") {
  mocks.initialState = state;
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/" element={<div>Home page</div>} />
        <Route path="/room/:roomCode/session" element={<RoomSessionPage />}>
          <Route index element={<div>Problems view</div>} />
          <Route path="solve" element={<div>Solver view</div>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

function dispatch(action: RoomAction) {
  act(() => mocks.dispatch?.(action));
}

function header() {
  return within(screen.getByTestId("room-header"));
}

const writeText = vi.fn<(text: string) => Promise<void>>();

beforeEach(() => {
  mocks.calls.length = 0;
  mocks.socket.connected = true;
  mocks.socket.connectionError = null;
  writeText.mockReset();
  writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
    writable: true,
  });
  setViewportWidth(1280);
  sessionStorage.setItem("displayName", "Ivy");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe("entry 1: the room error notice can be dismissed", () => {
  it("shows a Dismiss button on a rejected event, and dismissing removes the notice", async () => {
    const user = userEvent.setup();
    renderRoom({ ...running, interviewerEnabled: true });

    dispatch({
      type: "EVENT_REJECTED",
      payload: { event: SocketEvents.CODE_RUN, reason: "Too many runs. Try again shortly." },
    });

    const notice = screen.getByTestId("room-error-notice");
    expect(notice).toHaveTextContent("Too many runs. Try again shortly.");
    expect(notice).toHaveClass("pointer-events-none");
    const dismiss = within(notice).getByRole("button", { name: "Dismiss notice" });
    expect(dismiss).toHaveClass("pointer-events-auto");

    await user.click(dismiss);

    expect(screen.queryByTestId("room-error-notice")).toBeNull();
  });

  it("keeps the Reload action next to the dismiss control", () => {
    renderRoom({ ...running, lastError: "Reload to keep going.", isReloadNeeded: true });

    const notice = screen.getByTestId("room-error-notice");
    expect(within(notice).getByRole("button", { name: "Reload" })).toHaveClass(
      "pointer-events-auto",
    );
    expect(within(notice).getByRole("button", { name: "Dismiss notice" })).toBeInTheDocument();
  });

  it("offers no dismiss for a connection error, which the socket owns", () => {
    mocks.socket.connectionError = "Could not reach the server.";
    renderRoom(running);

    const notice = screen.getByTestId("room-error-notice");
    expect(notice).toHaveTextContent("Could not reach the server.");
    expect(within(notice).queryByRole("button", { name: "Dismiss notice" })).toBeNull();
  });
});

describe("entry 2: a repeated header End refusal shows again", () => {
  async function endFromHeader(user: ReturnType<typeof userEvent.setup>) {
    await user.click(header().getByRole("button", { name: "End interview" }));
    await user.click(
      within(screen.getByTestId("confirm-dialog")).getByRole("button", { name: "End interview" }),
    );
  }

  it("shows the notice for a second refusal with the same text", async () => {
    const user = userEvent.setup();
    renderRoom(running);
    const refusal = { type: "INTERVIEWER_ERROR", payload: { message: "Not now." } } as const;

    await endFromHeader(user);
    dispatch(refusal);
    const first = screen.getByTestId("header-end-error");
    await user.click(within(first).getByRole("button", { name: "Dismiss notice" }));
    expect(screen.queryByTestId("header-end-error")).toBeNull();

    await endFromHeader(user);
    dispatch(refusal);

    expect(screen.getByTestId("header-end-error")).toHaveTextContent("Not now.");
    expect(mocks.calls.filter((c) => c.event === SocketEvents.INTERVIEWER_END)).toHaveLength(2);
  });
});

describe("entry 3: the phone menu keeps focus after the view toggle", () => {
  it("moves focus to the menu button after choosing Problems", async () => {
    const user = userEvent.setup();
    setViewportWidth(375);
    renderRoom(running);

    const menuButton = header().getByRole("button", { name: "Room menu" });
    await user.click(menuButton);
    await user.click(screen.getByRole("menuitem", { name: "Problems" }));

    expect(screen.getByText("Problems view")).toBeInTheDocument();
    expect(menuButton).toHaveFocus();
  });

  it("returns focus to the menu button when the Leave dialog closes", async () => {
    const user = userEvent.setup();
    setViewportWidth(375);
    renderRoom(running);

    const menuButton = header().getByRole("button", { name: "Room menu" });
    await user.click(menuButton);
    await user.click(screen.getByRole("menuitem", { name: "Leave room" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(menuButton).toHaveFocus();
  });
});

describe("entry 4: a modified click on CodeShare doesn't ask to leave", () => {
  it.each([
    ["Ctrl", { ctrlKey: true }],
    ["Cmd", { metaKey: true }],
    ["Shift", { shiftKey: true }],
    ["middle button", { button: 1 }],
  ])("opens no confirm on a %s click", (_label, init) => {
    renderRoom(running);

    fireEvent.click(header().getByRole("link", { name: "CodeShare" }), init);

    expect(screen.queryByText("Leave this room?")).toBeNull();
  });

  it("still asks on a plain click", () => {
    renderRoom(running);

    fireEvent.click(header().getByRole("link", { name: "CodeShare" }));

    expect(screen.getByText("Leave this room?")).toBeInTheDocument();
  });
});

describe("entry 5: the waiting banner's invite link before room state", () => {
  it("builds the link from the route's room code", async () => {
    // fireEvent, since userEvent.setup() swaps in its own clipboard.
    renderRoom({}, "/room/qrs-tuv/session");

    fireEvent.click(
      within(screen.getByTestId("waiting-banner")).getByRole("button", {
        name: /copy invite link/i,
      }),
    );

    await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
    expect(writeText.mock.calls[0]?.[0]).toMatch(/\/room\/qrs-tuv$/);
  });
});

describe("entry 6: a second copy within 2 seconds is announced", () => {
  it("replaces the Copied text node and restarts the reset timer", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderRoom({ roomCode: "abc-xyz", users: [PAIR[0] as ClientRoomState["users"][number]] });
    const banner = within(screen.getByTestId("waiting-banner"));
    const region = banner.getByRole("status");

    await user.click(banner.getByTestId("copy-invite-button"));
    await waitFor(() => expect(region).toHaveTextContent("Copied"));
    const firstNode = within(region).getByText("Copied");

    act(() => vi.advanceTimersByTime(1_000));
    await user.click(banner.getByTestId("copy-invite-button"));
    await waitFor(() => expect(within(region).getByText("Copied")).not.toBe(firstNode));

    act(() => vi.advanceTimersByTime(1_500));
    expect(region).toHaveTextContent("Copied");

    act(() => vi.advanceTimersByTime(600));
    expect(region).not.toHaveTextContent("Copied");
  });
});

describe("entry 9: the phone menu shows the room mode", () => {
  it.each([
    ["interview", "Interview"],
    ["collaboration", "Collaboration"],
  ] as const)("shows the %s mode in the popup, not as a menu item", async (mode, label) => {
    const user = userEvent.setup();
    setViewportWidth(375);
    renderRoom({ ...running, mode });

    await user.click(header().getByRole("button", { name: "Room menu" }));

    const shown = screen.getByTestId("header-menu-label");
    expect(shown).toHaveTextContent(label);
    expect(shown.closest('[role="menu"]')).toBeNull();
    expect(screen.queryByRole("menuitem", { name: label })).toBeNull();
  });
});

describe("entry 10: the Help button is a 24px circle", () => {
  it("uses h-6 and w-6", () => {
    renderRoom(running);

    const help = header().getByRole("button", { name: "Help" });
    expect(help).toHaveClass("h-6", "w-6");
    expect(help).not.toHaveClass("h-5");
  });
});
