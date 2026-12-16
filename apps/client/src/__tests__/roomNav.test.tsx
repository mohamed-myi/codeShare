// Acceptance tests for t12-room-nav: AC-F19, AC-F20, AC-F21, AC-F6 and R-7.
// The header is tested through the room shell (RoomSessionPage) with mocked room
// and socket hooks. Width-dependent layout uses a mocked matchMedia (see SPEC
// "How each kind of criterion is tested").

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { type PublicProblem, SocketEvents } from "@codeshare/shared";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ClientRoomState, initialRoomState } from "../reducers/roomReducer.ts";

// ---------------------------------------------------------------------------
// Mocks

type LeaveCall = { event: string; args: unknown[] };

const mocks = vi.hoisted(() => {
  const calls: { event: string; args: unknown[] }[] = [];
  const ackLast = (args: unknown[], reply: unknown[]) => {
    const last = args[args.length - 1];
    if (typeof last === "function") (last as (...a: unknown[]) => void)(...reply);
  };
  const socket = {
    id: "socket-1",
    connected: true,
    emit: (event: string, ...args: unknown[]) => {
      calls.push({ event, args });
      ackLast(args, [{ ok: true }]);
      return socket;
    },
    emitWithAck: async (event: string, ...args: unknown[]) => {
      calls.push({ event, args });
      return { ok: true };
    },
    io: { reconnection: () => {} },
    timeout: (_ms: number) => ({
      emit: (event: string, ...args: unknown[]) => {
        calls.push({ event, args });
        ackLast(args, [null, { ok: true }]);
        return socket;
      },
      emitWithAck: async (event: string, ...args: unknown[]) => {
        calls.push({ event, args });
        return { ok: true };
      },
    }),
    on: () => socket,
    off: () => socket,
    disconnect: () => socket,
    close: () => socket,
  };
  return {
    calls,
    room: { state: null as unknown as ClientRoomState, dispatch: () => {} },
    socket: { socket, connected: true, connectionError: null as string | null },
    passThrough: ({ children }: { children: ReactNode }) => children,
  };
});

vi.mock("../hooks/useRoom.ts", () => ({ useRoom: () => mocks.room }));
vi.mock("../hooks/useSocket.ts", () => ({ useSocket: () => mocks.socket }));
vi.mock("../providers/SocketProvider.tsx", () => ({
  SocketProvider: mocks.passThrough,
  useSocketContext: () => mocks.socket,
}));
vi.mock("../providers/RoomProvider.tsx", () => ({ RoomProvider: mocks.passThrough }));
vi.mock("../providers/YjsProvider.tsx", () => ({ YjsProvider: mocks.passThrough }));

import { RoomSessionPage } from "../pages/RoomSessionPage.tsx";

// ---------------------------------------------------------------------------
// matchMedia mock that evaluates width queries against a simulated viewport.

const PHONE_WIDTH = 375;
const DESKTOP_WIDTH = 1280;

function toPx(value: string, unit: string): number {
  const n = Number(value);
  return unit === "px" ? n : n * 16;
}

function evaluateCondition(condition: string, width: number): boolean {
  const c = condition.trim().toLowerCase();
  if (c === "" || c === "screen" || c === "all" || c === "only screen") return true;
  const m = /^\((min|max)-width\s*:\s*([\d.]+)(px|em|rem)\)$/.exec(c);
  if (m) {
    const px = toPx(m[2] ?? "0", m[3] ?? "px");
    return m[1] === "min" ? width >= px : width <= px;
  }
  const range = /^\(width\s*(<=|>=|<|>)\s*([\d.]+)(px|em|rem)\)$/.exec(c);
  if (range) {
    const px = toPx(range[2] ?? "0", range[3] ?? "px");
    switch (range[1]) {
      case "<":
        return width < px;
      case "<=":
        return width <= px;
      case ">":
        return width > px;
      default:
        return width >= px;
    }
  }
  return false;
}

function evaluateQuery(query: string, width: number): boolean {
  return query.split(",").some((part) => {
    let p = part.trim().toLowerCase();
    let negate = false;
    if (p.startsWith("not ")) {
      negate = true;
      p = p.slice(4);
    }
    const result = p.split(/\s+and\s+/).every((condition) => evaluateCondition(condition, width));
    return negate ? !result : result;
  });
}

function setViewportWidth(width: number): void {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: evaluateQuery(query, width),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    })),
  );
}

// ---------------------------------------------------------------------------
// Helpers

const TWO_USERS = [
  { id: "u1", displayName: "Alice", role: "peer", connected: true },
  { id: "u2", displayName: "Bob", role: "peer", connected: true },
] as ClientRoomState["users"];

const PICKED_PROBLEM = {
  id: "p1",
  slug: "two-sum",
  title: "Two Sum",
  difficulty: "easy",
  category: "Arrays & Hashing",
  description: "Find two numbers.",
  constraints: [],
  hasSolution: false,
  timeLimitMs: 2000,
  source: "seed",
  sourceUrl: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
} as unknown as PublicProblem;

const pickedState: Partial<ClientRoomState> = {
  problemId: PICKED_PROBLEM.id,
  currentProblem: PICKED_PROBLEM,
};

/** Number of leave events the server had received when the Home page mounted. */
let leavesSeenAtHome: number | null = null;

function HomeMarker() {
  leavesSeenAtHome = leaveCalls().length;
  return <div data-testid="home-page">Home</div>;
}

function leaveCalls(): LeaveCall[] {
  return mocks.calls.filter((call) => call.event === SocketEvents.ROOM_LEAVE);
}

function renderRoom(
  state: Partial<ClientRoomState> = {},
  {
    width = DESKTOP_WIDTH,
    view = "problems",
  }: { width?: number; view?: "problems" | "solve" } = {},
) {
  setViewportWidth(width);
  mocks.room.state = {
    ...initialRoomState,
    roomCode: "abc-xyz",
    users: TWO_USERS,
    currentUserId: "u1",
    ...state,
  };
  const entry = view === "solve" ? "/room/abc-xyz/session/solve" : "/room/abc-xyz/session";
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/" element={<HomeMarker />} />
        <Route path="/room/:roomCode/session" element={<RoomSessionPage />}>
          <Route index element={<div data-testid="problems-view">Problems view</div>} />
          <Route path="solve" element={<div data-testid="solver-view">Solver view</div>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

function header(): HTMLElement {
  return screen.getByTestId("room-header");
}

function accessibleName(element: HTMLElement): string {
  return (element.getAttribute("aria-label") ?? element.textContent ?? "").trim();
}

/** The phone header's menu button: a popup trigger, or a button named "Menu"/"More". */
function getMenuButton(): HTMLElement {
  const candidates = within(header())
    .getAllByRole("button")
    .filter(
      (button) =>
        button.hasAttribute("aria-haspopup") || /\b(menu|more)\b/i.test(accessibleName(button)),
    );
  expect(candidates.length).toBeGreaterThan(0);
  return candidates[0] as HTMLElement;
}

/** An item named `name`, as a menu item or a plain button. */
function queryItem(name: string | RegExp): HTMLElement | null {
  return screen.queryByRole("menuitem", { name }) ?? screen.queryByRole("button", { name });
}

function leaveDialog(): HTMLElement {
  return screen.getByRole("dialog", { name: "Leave this room?" });
}

const CLIENT_SRC = path.resolve(__dirname, "..");

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === "__tests__") continue;
      out.push(...listSourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

beforeEach(() => {
  sessionStorage.setItem("displayName", "Alice");
  mocks.calls.length = 0;
  mocks.socket.connected = true;
  mocks.socket.connectionError = null;
  leavesSeenAtHome = null;
});

afterEach(() => {
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// AC-F19

describe("AC-F19: no Join control in the room header", () => {
  it("has no Join button in the room header", () => {
    renderRoom();

    expect(within(header()).queryByTestId("join-room-button")).toBeNull();
    expect(within(header()).queryByRole("button", { name: /^join$/i })).toBeNull();
    expect(within(header()).queryByText(/^Join$/)).toBeNull();
  });

  it("has no Join entry in the phone header menu either", async () => {
    const user = userEvent.setup();
    renderRoom({}, { width: PHONE_WIDTH });

    await user.click(getMenuButton());

    expect(queryItem(/^join$/i)).toBeNull();
    expect(screen.queryByRole("dialog", { name: /join room/i })).toBeNull();
  });

  it("deletes the Join room dialog component and every reference to it", () => {
    expect(existsSync(path.join(CLIENT_SRC, "components", "JoinRoomDialog.tsx"))).toBe(false);
    const referencing = listSourceFiles(CLIENT_SRC).filter((file) =>
      readFileSync(file, "utf8").includes("JoinRoomDialog"),
    );
    expect(referencing).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// AC-F20 and R-7

describe("AC-F20: Home link and Leave room ask first", () => {
  it("renders CodeShare in the header as a link to Home", () => {
    renderRoom();

    const link = within(header()).getByRole("link", { name: /codeshare/i });
    expect(link).toHaveAttribute("href", "/");
  });

  it("has a Leave room button in the room header", () => {
    renderRoom();

    expect(within(header()).getByRole("button", { name: "Leave room" })).toBeInTheDocument();
  });

  it("asks 'Leave this room?' when the Leave room button is pressed, without leaving yet", async () => {
    const user = userEvent.setup();
    renderRoom();

    await user.click(within(header()).getByRole("button", { name: "Leave room" }));

    expect(leaveDialog()).toBeInTheDocument();
    expect(screen.getByTestId("problems-view")).toBeInTheDocument();
    expect(screen.queryByTestId("home-page")).toBeNull();
    expect(leaveCalls()).toHaveLength(0);
  });

  it("asks 'Leave this room?' when the CodeShare link is clicked, without leaving yet", async () => {
    const user = userEvent.setup();
    renderRoom();

    await user.click(within(header()).getByRole("link", { name: /codeshare/i }));

    expect(leaveDialog()).toBeInTheDocument();
    expect(screen.getByTestId("problems-view")).toBeInTheDocument();
    expect(screen.queryByTestId("home-page")).toBeNull();
    expect(leaveCalls()).toHaveLength(0);
  });

  it("stays in the room and tells the server nothing when the leave is cancelled", async () => {
    const user = userEvent.setup();
    renderRoom();

    await user.click(within(header()).getByRole("button", { name: "Leave room" }));
    await user.click(within(leaveDialog()).getByRole("button", { name: /cancel/i }));

    expect(screen.queryByRole("dialog", { name: "Leave this room?" })).toBeNull();
    expect(screen.getByTestId("problems-view")).toBeInTheDocument();
    expect(screen.queryByTestId("home-page")).toBeNull();
    expect(leaveCalls()).toHaveLength(0);
  });

  it("sends ROOM_LEAVE to the server before moving Home on a confirmed Leave room", async () => {
    const user = userEvent.setup();
    renderRoom();

    await user.click(within(header()).getByRole("button", { name: "Leave room" }));
    const dialog = leaveDialog();
    const confirm = within(dialog)
      .getAllByRole("button")
      .find((button) => !/cancel/i.test(accessibleName(button)));
    expect(confirm).toBeDefined();
    await user.click(confirm as HTMLElement);

    await waitFor(() => expect(screen.getByTestId("home-page")).toBeInTheDocument());
    expect(leaveCalls()).toHaveLength(1);
    expect(leavesSeenAtHome).toBe(1);
  });

  it("sends ROOM_LEAVE before moving Home on a confirmed CodeShare link click", async () => {
    const user = userEvent.setup();
    renderRoom({}, { view: "solve" });

    await user.click(within(header()).getByRole("link", { name: /codeshare/i }));
    const confirm = within(leaveDialog())
      .getAllByRole("button")
      .find((button) => !/cancel/i.test(accessibleName(button)));
    expect(confirm).toBeDefined();
    await user.click(confirm as HTMLElement);

    await waitFor(() => expect(screen.getByTestId("home-page")).toBeInTheDocument());
    expect(leaveCalls()).toHaveLength(1);
    expect(leavesSeenAtHome).toBe(1);
  });

  it("R-7: the leave confirm is the shared modal dialog: Escape closes it and focus returns", async () => {
    const user = userEvent.setup();
    renderRoom();

    const leaveButton = within(header()).getByRole("button", { name: "Leave room" });
    await user.click(leaveButton);

    const dialog = leaveDialog();
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog.contains(document.activeElement)).toBe(true);

    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog", { name: "Leave this room?" })).toBeNull();
    expect(document.activeElement).toBe(leaveButton);
    expect(screen.getByTestId("problems-view")).toBeInTheDocument();
    expect(leaveCalls()).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// AC-F21

describe("AC-F21: Back to Solver is hidden until a problem is picked", () => {
  it("hides Back to Solver on the Problems view before any problem is picked", () => {
    renderRoom({ problemId: null, currentProblem: null });

    expect(screen.queryByText("Back to Solver")).toBeNull();
    expect(screen.queryByRole("button", { name: /back to solver/i })).toBeNull();
    expect(screen.queryByRole("link", { name: /back to solver/i })).toBeNull();
  });

  it("shows Back to Solver only once a problem is picked, and it opens the Solver", async () => {
    const user = userEvent.setup();
    const unpicked = renderRoom({ problemId: null, currentProblem: null });
    expect(screen.queryByText("Back to Solver")).toBeNull();
    unpicked.unmount();

    renderRoom(pickedState);
    await user.click(within(header()).getByText("Back to Solver"));

    expect(screen.getByTestId("solver-view")).toBeInTheDocument();
    expect(within(header()).getByText("Problems")).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// AC-F6

describe("AC-F6: phone header below 640px", () => {
  it("shows the logo, the Share button and the partner avatars", () => {
    renderRoom({}, { width: PHONE_WIDTH });

    const bar = header();
    expect(within(bar).getByRole("link", { name: /codeshare/i })).toHaveAttribute("href", "/");
    expect(within(bar).getByTestId("room-code")).toBeInTheDocument();
    expect(within(bar).getByTestId("room-code")).toHaveAccessibleName(/share/i);
    const bobShown =
      bar.querySelector('[aria-label*="Bob"]') !== null ||
      within(bar).queryAllByText(/Bob/).length > 0;
    expect(bobShown).toBe(true);
  });

  it("moves Leave room into a menu instead of the header bar", () => {
    renderRoom(pickedState, { width: PHONE_WIDTH });

    expect(screen.queryByRole("button", { name: "Leave room" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Leave room" })).toBeNull();
    expect(getMenuButton()).toBeInTheDocument();
  });

  it("opens the menu with Leave room inside it", async () => {
    const user = userEvent.setup();
    renderRoom(pickedState, { width: PHONE_WIDTH });

    await user.click(getMenuButton());

    expect(queryItem("Leave room")).not.toBeNull();
  });

  it("asks 'Leave this room?' from the menu's Leave room, then tells the server and goes Home", async () => {
    const user = userEvent.setup();
    renderRoom(pickedState, { width: PHONE_WIDTH });

    await user.click(getMenuButton());
    await user.click(queryItem("Leave room") as HTMLElement);

    const dialog = leaveDialog();
    expect(leaveCalls()).toHaveLength(0);
    const confirm = within(dialog)
      .getAllByRole("button")
      .find((button) => !/cancel/i.test(accessibleName(button)));
    expect(confirm).toBeDefined();
    await user.click(confirm as HTMLElement);

    await waitFor(() => expect(screen.getByTestId("home-page")).toBeInTheDocument());
    expect(leaveCalls()).toHaveLength(1);
    expect(leavesSeenAtHome).toBe(1);
  });

  it("keeps Leave room in the header bar at 840px and wider in a Collaboration room", () => {
    renderRoom(pickedState, { width: 840 });

    expect(within(header()).getByRole("button", { name: "Leave room" })).toBeInTheDocument();
  });

  it("keeps Leave room in the header bar at 1280px and wider in an interview room", () => {
    renderRoom({ ...pickedState, mode: "interview" }, { width: 1280 });

    expect(within(header()).getByRole("button", { name: "Leave room" })).toBeInTheDocument();
  });
});
