// Acceptance tests for longrun ux-fixes task t27-titles-labels.
// AC-F70: "Problems | <code> | CodeShare" on the Problems page and
// "<problem> | <code> | CodeShare" in the Solver.
// R-11: text from the server (the problem title) reaches the title as text, never as HTML.
// The pages run under the real RoomProvider with the mock socket, so the title follows
// room state the way it does in the app.

import { SocketEvents } from "@codeshare/shared";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { Link, MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockSocket } from "./utils/mock-socket.ts";
import { joinedAt, problemLoadedAt, syncAt } from "./utils/roomOrderFixtures.ts";

const mocks = vi.hoisted(() => ({
  socket: null as unknown as ReturnType<typeof import("./utils/mock-socket.ts").createMockSocket>,
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("../hooks/useSocket.ts", () => ({
  useSocket: () => ({
    socket: mocks.socket,
    connected: mocks.socket.connected,
    connectionError: null,
  }),
}));
vi.mock("../providers/YjsProvider.tsx", () => ({
  YjsProvider: ({ children }: { children: ReactNode }) => children,
  useYjsContext: () => ({ doc: null, provider: null }),
}));
vi.mock("../lib/logger.ts", () => ({ getBrowserLogger: () => mocks.logger }));
vi.mock("../lib/testControls.ts", () => ({ getJoinAckDelayMs: () => 0 }));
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
import { SolverPage } from "../pages/SolverPage.tsx";
import { NoticeProvider } from "../providers/NoticeProvider.tsx";
import { RoomProvider } from "../providers/RoomProvider.tsx";

mocks.socket = createMockSocket();

const STALE_TITLE = "stale title from an earlier page";

const USERS = [
  { id: "user-1", displayName: "Alice", role: "peer" as const, connected: true },
  { id: "user-2", displayName: "Bob", role: "peer" as const, connected: true },
];

function Shell() {
  return (
    <NoticeProvider>
      <RoomProvider>
        <nav>
          <Link to="/room/abc-xyz/session">to problems</Link>
          <Link to="/room/abc-xyz/session/solve">to solver</Link>
        </nav>
        <Outlet />
      </RoomProvider>
    </NoticeProvider>
  );
}

function renderRoom(view: "problems" | "solve") {
  const entry = view === "solve" ? "/room/abc-xyz/session/solve" : "/room/abc-xyz/session";
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/room/:roomCode/session" element={<Shell />}>
          <Route index element={<ProblemsPage />} />
          <Route path="solve" element={<SolverPage />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

/** Alice joins a Collaboration room with Bob. Returns the next free state version. */
function joinRoom({ problemTitle }: { problemTitle?: string | null } = {}): number {
  const withProblem = problemTitle !== null;
  act(() => {
    mocks.socket.trigger("connect");
    mocks.socket.trigger(SocketEvents.USER_JOINED, joinedAt(1, true));
    mocks.socket.trigger(SocketEvents.USER_JOINED, joinedAt(2, false));
    mocks.socket.trigger(
      SocketEvents.ROOM_SYNC,
      syncAt(3, { users: USERS, problemId: withProblem ? "p1" : null }),
    );
    if (withProblem) {
      const payload = problemLoadedAt(3, "p1");
      if (problemTitle !== undefined) payload.problem.title = problemTitle;
      mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, payload);
    }
  });
  return 4;
}

async function expectTitle(title: string) {
  await waitFor(() => expect(document.title).toBe(title));
}

beforeEach(() => {
  document.title = STALE_TITLE;
  sessionStorage.setItem("displayName", "Alice");
  localStorage.clear();
});

afterEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  mocks.socket.reset();
  vi.unstubAllGlobals();
});

describe("AC-F70: Problems page title", () => {
  it('titles the Problems page "Problems | <code> | CodeShare" before a problem is picked', async () => {
    renderRoom("problems");
    joinRoom({ problemTitle: null });

    await screen.findByRole("heading", { level: 1, name: "Problems" });
    await expectTitle("Problems | abc-xyz | CodeShare");
  });

  it("keeps the Problems title when a problem is already picked", async () => {
    renderRoom("problems");
    joinRoom({ problemTitle: "Two Sum" });

    await screen.findByRole("heading", { level: 1, name: "Problems" });
    await expectTitle("Problems | abc-xyz | CodeShare");
  });
});

describe("AC-F70: Solver title", () => {
  it('titles the Solver "<problem> | <code> | CodeShare"', async () => {
    renderRoom("solve");
    joinRoom({ problemTitle: "Two Sum" });

    expect((await screen.findAllByText("Two Sum")).length).toBeGreaterThan(0);
    await expectTitle("Two Sum | abc-xyz | CodeShare");
  });

  it("updates the Solver title when the problem changes", async () => {
    renderRoom("solve");
    const version = joinRoom({ problemTitle: "Two Sum" });
    await expectTitle("Two Sum | abc-xyz | CodeShare");

    act(() => {
      const payload = problemLoadedAt(version, "p2");
      payload.problem.title = "Contains Duplicate";
      mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, payload);
    });

    await expectTitle("Contains Duplicate | abc-xyz | CodeShare");
  });

  it("switches between the Problems and Solver titles as the person moves", async () => {
    const user = userEvent.setup();
    renderRoom("problems");
    joinRoom({ problemTitle: "Two Sum" });
    await expectTitle("Problems | abc-xyz | CodeShare");

    await user.click(screen.getByRole("link", { name: "to solver" }));
    await expectTitle("Two Sum | abc-xyz | CodeShare");

    await user.click(screen.getByRole("link", { name: "to problems" }));
    await expectTitle("Problems | abc-xyz | CodeShare");
  });
});

describe("R-11: titles render server text as text", () => {
  it("puts a problem title that looks like HTML into the title literally", async () => {
    const hostile = '<img src=x onerror="window.__titleXss=1">';
    renderRoom("solve");
    joinRoom({ problemTitle: hostile });

    await expectTitle(`${hostile} | abc-xyz | CodeShare`);
    expect(document.head.querySelector("title img")).toBeNull();
    expect(document.querySelectorAll('img[src="x"]')).toHaveLength(0);
    expect((window as unknown as { __titleXss?: number }).__titleXss).toBeUndefined();
  });
});
