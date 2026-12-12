import {
  type ProblemListItem,
  type RoomState,
  SocketEvents,
  type UserJoinedPayload,
} from "@codeshare/shared";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockSocket } from "./utils/mock-socket.ts";
import { problemLoadedAt, syncAt } from "./utils/roomOrderFixtures.ts";

// t21-import-flag: AC-F27 (the client learns whether import is on when it joins the room,
// and hides every Import control when it's off). R-1: the flag comes from the server's join
// payload and is validated on the client. R-3: a reconnect or a later room state keeps the
// import setting. Tested at the Problems and Solver pages with the mock socket and the real
// room provider, so the flag travels the same path it does in the app.

const mocks = vi.hoisted(() => ({
  socket: null as unknown as ReturnType<typeof import("./utils/mock-socket.ts").createMockSocket>,
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  problems: [] as ProblemListItem[],
}));

vi.mock("../hooks/useSocket.ts", () => ({
  useSocket: () => ({
    socket: mocks.socket,
    connected: mocks.socket.connected,
    connectionError: null,
  }),
}));
vi.mock("../hooks/useProblems.ts", () => ({
  useProblems: () => ({ problems: mocks.problems, loading: false, error: null }),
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

type Role = "peer" | "interviewer" | "candidate";
type Mode = "collaboration" | "interview";
type Page = "problems" | "solver";

const DESKTOP_WIDTH = 1280;
const PHONE_WIDTH = 375;

// ---------------------------------------------------------------------------
// matchMedia mock that evaluates simple width queries against a simulated viewport.

let viewportWidth = DESKTOP_WIDTH;

function evaluateQuery(query: string, width: number): boolean {
  return query
    .toLowerCase()
    .split(/\s+and\s+/)
    .every((condition) => {
      const m = /\((min|max)-width\s*:\s*([\d.]+)px\)/.exec(condition);
      if (!m) return false;
      const px = Number(m[2]);
      return m[1] === "min" ? width >= px : width <= px;
    });
}

function installMatchMedia(): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      get matches() {
        return evaluateQuery(query, viewportWidth);
      },
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: () => false,
    })),
  );
}

function setViewportWidth(width: number): void {
  viewportWidth = width;
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
}

// ---------------------------------------------------------------------------
// Room helpers

const PROBLEM: ProblemListItem = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "two-sum",
  title: "Two Sum",
  difficulty: "easy",
  category: "Arrays & Hashing",
};

function renderPage(page: Page) {
  const path = page === "problems" ? "/room/:roomCode/session" : "/room/:roomCode/session/solve";
  const entry = page === "problems" ? "/room/abc-xyz/session" : "/room/abc-xyz/session/solve";
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route
          path={path}
          element={
            <NoticeProvider>
              <RoomProvider>{page === "problems" ? <ProblemsPage /> : <SolverPage />}</RoomProvider>
            </NoticeProvider>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
}

function partnerRoleFor(role: Role): Role {
  if (role === "interviewer") return "candidate";
  if (role === "candidate") return "interviewer";
  return "peer";
}

function joinPayload(
  stateVersion: number,
  isOwn: boolean,
  role: Role,
  mode: Mode,
  isImportEnabled: unknown,
): UserJoinedPayload {
  const token = isOwn ? "b".repeat(32) : "";
  return {
    userId: isOwn ? "user-1" : "user-2",
    displayName: isOwn ? "Alice" : "Bob",
    role,
    mode,
    reconnectToken: token,
    yjsToken: token,
    stateVersion,
    // Invalid values are sent on purpose by the validation tests.
    isImportEnabled: isImportEnabled as boolean,
  };
}

function roomSync(stateVersion: number, role: Role, mode: Mode): RoomState {
  return syncAt(stateVersion, {
    mode,
    problemId: "p1",
    users: [
      { id: "user-1", displayName: "Alice", role, connected: true },
      { id: "user-2", displayName: "Bob", role: partnerRoleFor(role), connected: true },
    ],
  });
}

interface JoinOptions {
  role?: Role;
  mode?: Mode;
  isImportEnabled: unknown;
}

/** This user (Alice) joins a room with Bob. Returns the next free state version. */
function joinRoom({ role = "peer", mode = "collaboration", isImportEnabled }: JoinOptions): number {
  act(() => {
    mocks.socket.trigger("connect");
    mocks.socket.trigger(
      SocketEvents.USER_JOINED,
      joinPayload(1, true, role, mode, isImportEnabled),
    );
    mocks.socket.trigger(
      SocketEvents.USER_JOINED,
      joinPayload(2, false, partnerRoleFor(role), mode, isImportEnabled),
    );
    mocks.socket.trigger(SocketEvents.ROOM_SYNC, roomSync(3, role, mode));
    mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, problemLoadedAt(3, "p1"));
  });
  return 4;
}

/** Every Import control on the page, by accessible name or by test id. */
function importControls(): HTMLElement[] {
  const byName = screen.queryAllByRole("button", { name: /import/i });
  const byTestId = [
    ...screen.queryAllByTestId("open-import-dialog"),
    ...screen.queryAllByTestId("solver-import-button"),
  ];
  return [...new Set([...byName, ...byTestId])];
}

function enabledImportControls(): HTMLElement[] {
  return importControls().filter((element) => !(element as HTMLButtonElement).disabled);
}

beforeEach(() => {
  mocks.socket.reset();
  mocks.problems = [PROBLEM];
  sessionStorage.setItem("displayName", "Alice");
  setViewportWidth(DESKTOP_WIDTH);
  installMatchMedia();
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------

describe.each(["problems", "solver"] as const)("AC-F27: Import controls on the %s page", (page) => {
  it("hides every Import control when the join says import is off", () => {
    renderPage(page);
    joinRoom({ isImportEnabled: false });

    expect(importControls()).toHaveLength(0);
    expect(screen.queryByTestId("import-dialog")).toBeNull();
  });

  it("follows the server's flag: on shows Import, off hides it", () => {
    renderPage(page);
    joinRoom({ isImportEnabled: true });
    expect(enabledImportControls().length).toBeGreaterThan(0);

    cleanup();
    mocks.socket.reset();

    renderPage(page);
    joinRoom({ isImportEnabled: false });
    expect(importControls()).toHaveLength(0);
  });

  it("hides Import from the interviewer of an interview room when import is off", () => {
    renderPage(page);
    joinRoom({ role: "interviewer", mode: "interview", isImportEnabled: false });

    expect(importControls()).toHaveLength(0);
  });

  it("keeps Import after a reconnect and a later room state (R-3)", () => {
    renderPage(page);
    const next = joinRoom({ isImportEnabled: true });
    expect(enabledImportControls().length).toBeGreaterThan(0);

    act(() => {
      mocks.socket.trigger("disconnect");
      mocks.socket.trigger("connect");
      mocks.socket.trigger(
        SocketEvents.USER_JOINED,
        joinPayload(next, true, "peer", "collaboration", true),
      );
      mocks.socket.trigger(SocketEvents.ROOM_SYNC, roomSync(next + 1, "peer", "collaboration"));
    });

    // The later room state carries no flag, so it must not drop the one from the join.
    expect(enabledImportControls().length).toBeGreaterThan(0);
  });

  it.each([
    ["a string", "true"],
    ["a number", 1],
    ["missing", undefined],
  ] as const)("doesn't offer Import when the join's flag is %s (R-1)", (_label, flag) => {
    renderPage(page);
    joinRoom({ isImportEnabled: flag });

    expect(importControls()).toHaveLength(0);
  });
});

describe("AC-F27: Import on the Problems page at phone width", () => {
  it("hides the Import control in the phone layout when import is off", () => {
    setViewportWidth(PHONE_WIDTH);
    installMatchMedia();
    renderPage("problems");
    joinRoom({ isImportEnabled: false });

    expect(importControls()).toHaveLength(0);
  });
});
