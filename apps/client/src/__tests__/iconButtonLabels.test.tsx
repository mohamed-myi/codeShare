// Acceptance tests for longrun ux-fixes task t27-titles-labels.
// AC-F35 and R-8: every icon-only button has a screen reader label. Every button, link,
// tab and menu item on every page has an accessible name.
// The pages are swept in their main states: the App routes, and the room shell with the
// Problems page and the Solver, in both modes and at desktop and phone width.

import type { Problem, StatusResponse } from "@codeshare/shared";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../App.js";
import { type ClientRoomState, initialRoomState } from "../reducers/roomReducer.ts";
import { server } from "./mocks/server.js";

const mocks = vi.hoisted(() => {
  const socket = {
    id: "socket-1",
    connected: true,
    emit: (..._args: unknown[]) => socket,
    on: () => socket,
    off: () => socket,
    timeout: () => ({ emit: () => socket }),
    disconnect: () => socket,
    close: () => socket,
  };
  return {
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
vi.mock("../providers/YjsProvider.tsx", () => ({
  YjsProvider: mocks.passThrough,
  useYjsContext: () => ({ doc: null, provider: null }),
}));
vi.mock("y-monaco", () => ({ MonacoBinding: vi.fn(() => ({ destroy: vi.fn() })) }));
vi.mock("@monaco-editor/react", () => ({ default: () => <div data-testid="mock-editor" /> }));
vi.mock("../lib/monacoEnvironment.ts", () => ({}));
vi.mock("react-resizable-panels", () => ({
  Panel: ({ children, ...props }: { children: ReactNode; [key: string]: unknown }) => (
    <div data-testid={`panel-${props.id ?? "unknown"}`}>{children}</div>
  ),
  Group: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Separator: ({ id }: { id?: string }) => <div data-testid={id ?? "resize-handle"} />,
}));

import { ProblemsPage } from "../pages/ProblemsPage.tsx";
import { RoomSessionPage } from "../pages/RoomSessionPage.tsx";
import { SolverPage } from "../pages/SolverPage.tsx";

// ---------------------------------------------------------------------------
// The sweep

const CONTROL_SELECTOR = [
  "button",
  "a[href]",
  '[role="button"]',
  '[role="link"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="combobox"]',
].join(",");

function isHidden(element: Element): boolean {
  for (let node: Element | null = element; node; node = node.parentElement) {
    if (node.getAttribute("aria-hidden") === "true") return true;
    if (node instanceof HTMLElement && node.hidden) return true;
  }
  return false;
}

function describeControl(element: Element): string {
  const testId = element.getAttribute("data-testid");
  const tag = element.tagName.toLowerCase();
  return testId ? `${tag}[data-testid="${testId}"]` : element.outerHTML.slice(0, 160);
}

/** The text a control shows, ignoring the content of icons. */
function visibleText(element: Element): string {
  const clone = element.cloneNode(true) as Element;
  for (const icon of Array.from(clone.querySelectorAll("svg, img, [aria-hidden='true']"))) {
    icon.remove();
  }
  return (clone.textContent ?? "").trim();
}

function hasLabelAttribute(element: Element): boolean {
  const label = element.getAttribute("aria-label")?.trim();
  if (label) return true;
  const labelledBy = element.getAttribute("aria-labelledby")?.trim();
  if (!labelledBy) return false;
  return labelledBy
    .split(/\s+/)
    .some((id) => (document.getElementById(id)?.textContent ?? "").trim().length > 0);
}

/** Controls with no accessible name. */
function unnamedControls(): string[] {
  const offenders: string[] = [];
  for (const element of Array.from(document.body.querySelectorAll(CONTROL_SELECTOR))) {
    if (isHidden(element)) continue;
    try {
      expect(element).toHaveAccessibleName();
    } catch {
      offenders.push(describeControl(element));
    }
  }
  return offenders;
}

/** A control is icon-only when it shows no word: only icons, or a symbol such as "?" or "x". */
function isIconOnly(element: Element): boolean {
  return !/[\p{L}\p{N}]{2,}/u.test(visibleText(element));
}

/** Icon-only controls without an aria-label or aria-labelledby. */
function unlabelledIconControls(): string[] {
  return Array.from(document.body.querySelectorAll(CONTROL_SELECTOR))
    .filter((element) => !isHidden(element))
    .filter(isIconOnly)
    .filter((element) => !hasLabelAttribute(element))
    .map(describeControl);
}

function expectEveryControlLabelled() {
  expect(document.body.querySelectorAll(CONTROL_SELECTOR).length).toBeGreaterThan(0);
  expect(unnamedControls()).toEqual([]);
  expect(unlabelledIconControls()).toEqual([]);
}

// ---------------------------------------------------------------------------
// matchMedia

function setViewportWidth(width: number): void {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => {
      const q = query.toLowerCase();
      let matches = false;
      const min = /min-width\s*:\s*(\d+)px/.exec(q);
      const max = /max-width\s*:\s*(\d+)px/.exec(q);
      const lt = /width\s*<\s*(\d+)px/.exec(q);
      if (min) matches = width >= Number(min[1]);
      else if (max) matches = width <= Number(max[1]);
      else if (lt) matches = width < Number(lt[1]);
      return {
        matches,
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

const PHONE_WIDTH = 375;
const DESKTOP_WIDTH = 1280;

// ---------------------------------------------------------------------------
// App routes

const STATUS: StatusResponse = {
  status: "ok",
  uptimeSeconds: 3_600,
  version: "abc1234",
  startedAt: "2026-07-16T12:00:00.000Z",
  current: {
    timestamp: "2026-07-17T12:00:00.000Z",
    activeRooms: 1,
    socketConnections: 2,
    yjsConnections: 2,
    executionsToday: 3,
    executionLatency: { p50: 800, p95: 2000, p99: 4000, count: 3 },
    heapUsedMB: 60,
    rssMB: 120,
    eventLoopLagMs: 1,
  },
  dependencies: [{ name: "judge0", circuitState: "closed", available: true }],
  counters: {
    roomsCreatedToday: 1,
    hintsDeliveredToday: 0,
    interviewerInterventionsToday: 0,
    scorecardsGeneratedToday: 0,
    rateLimitRejectionsToday: 0,
  },
  history: [],
};

function renderAppAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

async function settle() {
  await screen.findByRole("main");
  await waitFor(() => expect(screen.queryByText("Loading...")).not.toBeInTheDocument());
}

// ---------------------------------------------------------------------------
// Room shell

const PROBLEM = {
  id: "p1",
  slug: "two-sum",
  title: "Two Sum",
  difficulty: "easy",
  category: "Arrays & Hashing",
  description: "Find two numbers.",
  constraints: [],
  solution: "def two_sum(): pass",
  timeLimitMs: 2000,
  source: "seed",
  sourceUrl: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
} as unknown as Problem;

const PEERS = [
  { id: "u1", displayName: "Alice", role: "peer", connected: true },
  { id: "u2", displayName: "Bob", role: "peer", connected: false },
] as ClientRoomState["users"];

const INTERVIEW_USERS = [
  { id: "u1", displayName: "Ivy", role: "interviewer", connected: true },
  { id: "u2", displayName: "Cal", role: "candidate", connected: true },
] as ClientRoomState["users"];

const collaboration: Partial<ClientRoomState> = {
  mode: "collaboration",
  users: PEERS,
  currentUserId: "u1",
  problemId: PROBLEM.id,
  currentProblem: PROBLEM,
};

const interview: Partial<ClientRoomState> = {
  mode: "interview",
  users: INTERVIEW_USERS,
  currentUserId: "u1",
  problemId: PROBLEM.id,
  currentProblem: PROBLEM,
  interviewStartedAt: "2026-12-12T10:00:00.000Z",
  interviewEndedAt: null,
  interviewTargetMinutes: 45,
  interviewElapsedMs: 60_000,
  interviewerEnabled: true,
};

const waitingAlone: Partial<ClientRoomState> = {
  mode: "collaboration",
  users: [{ id: "u1", displayName: "Alice", role: "peer", connected: true }],
  currentUserId: "u1",
  problemId: null,
  currentProblem: null,
};

function renderRoom(
  state: Partial<ClientRoomState>,
  { view, width }: { view: "problems" | "solve"; width: number },
) {
  setViewportWidth(width);
  mocks.room.state = { ...initialRoomState, roomCode: "abc-xyz", ...state };
  const entry = view === "solve" ? "/room/abc-xyz/session/solve" : "/room/abc-xyz/session";
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/room/:roomCode/session" element={<RoomSessionPage />}>
          <Route index element={<ProblemsPage />} />
          <Route path="solve" element={<SolverPage />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  mocks.socket.connected = true;
  server.use(http.get("*/api/status", () => HttpResponse.json(STATUS)));
});

afterEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("AC-F35 and R-8: accessible names on the App routes", () => {
  it.each([
    "/",
    "/room/abc-xyz",
    "/privacy",
    "/terms",
    "/no-such-page",
  ])("names every control on %s", async (path) => {
    renderAppAt(path);
    await settle();
    // The Join page shows "Checking room..." first, so wait for its form before the sweep.
    if (path === "/room/abc-xyz") await screen.findByRole("form", { name: "Join room" });

    expectEveryControlLabelled();
  });

  it("names every control on the Status page", async () => {
    renderAppAt("/status");
    await screen.findByText("All systems operational");

    expectEveryControlLabelled();
  });

  it("names every control on the Home page's Join tab", async () => {
    const user = userEvent.setup();
    renderAppAt("/");
    await settle();

    const joinTab = screen.getAllByRole("tab").find((tab) => /join/i.test(tab.textContent ?? ""));
    expect(joinTab).toBeDefined();
    await user.click(joinTab as HTMLElement);

    expectEveryControlLabelled();
  });

  it("names every control on the Join page when the request fails", async () => {
    server.use(http.get("*/api/rooms/:roomCode", () => HttpResponse.error()));
    renderAppAt("/room/abc-xyz");
    await screen.findByRole("button", { name: /retry/i });

    expectEveryControlLabelled();
  });
});

describe("AC-F35 and R-8: accessible names in the room", () => {
  const cases: Array<{
    name: string;
    state: Partial<ClientRoomState>;
    view: "problems" | "solve";
    width: number;
  }> = [
    { name: "Problems, desktop", state: collaboration, view: "problems", width: DESKTOP_WIDTH },
    { name: "Problems, phone", state: collaboration, view: "problems", width: PHONE_WIDTH },
    {
      name: "Problems, waiting alone",
      state: waitingAlone,
      view: "problems",
      width: DESKTOP_WIDTH,
    },
    { name: "Solver, desktop", state: collaboration, view: "solve", width: DESKTOP_WIDTH },
    { name: "Solver, phone", state: collaboration, view: "solve", width: PHONE_WIDTH },
    { name: "interview Solver, desktop", state: interview, view: "solve", width: DESKTOP_WIDTH },
    { name: "interview Solver, phone", state: interview, view: "solve", width: PHONE_WIDTH },
  ];

  it.each(cases)("names every control: $name", async ({ state, view, width }) => {
    sessionStorage.setItem("displayName", "Alice");
    renderRoom(state, { view, width });
    await screen.findByTestId("room-header");

    expectEveryControlLabelled();
  });

  it("names every item in the phone header menu", async () => {
    const user = userEvent.setup();
    sessionStorage.setItem("displayName", "Ivy");
    renderRoom(interview, { view: "solve", width: PHONE_WIDTH });

    await user.click(await screen.findByRole("button", { name: "Room menu" }));

    expectEveryControlLabelled();
  });

  it("labels the Help button, which shows only a question mark", async () => {
    sessionStorage.setItem("displayName", "Alice");
    renderRoom(collaboration, { view: "problems", width: DESKTOP_WIDTH });

    const help = await screen.findByTestId("help-button");
    expect(help).toHaveAttribute("aria-label");
    expect(help).toHaveAccessibleName(/help/i);
  });
});
