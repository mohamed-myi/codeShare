import {
  type ProblemLoadedPayload,
  type RoomState,
  SocketEvents,
  type UserJoinedPayload,
} from "@codeshare/shared";
import { act, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockSocket } from "./utils/mock-socket.ts";
import { problemLoadedAt, syncAt } from "./utils/roomOrderFixtures.ts";

// d01-solution-privacy: AC-XD1d (Show solution reads hasSolution) with R-1 (the client checks
// hasSolution with Zod; an invalid value counts as false) and R-21 (the load carries no text).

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

import { SolverPage } from "../pages/SolverPage.tsx";
import { NoticeProvider } from "../providers/NoticeProvider.tsx";
import { RoomProvider } from "../providers/RoomProvider.tsx";

mocks.socket = createMockSocket();

const NO_SOLUTION_TOOLTIP = "No solution available for imported problems.";

function renderSolver() {
  return render(
    <MemoryRouter initialEntries={["/room/abc-xyz/session/solve"]}>
      <Routes>
        <Route
          path="/room/:roomCode/session/solve"
          element={
            <NoticeProvider>
              <RoomProvider>
                <SolverPage />
              </RoomProvider>
            </NoticeProvider>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
}

function ownJoin(stateVersion: number): UserJoinedPayload {
  const token = "b".repeat(32);
  return {
    userId: "user-1",
    displayName: "Alice",
    role: "interviewer",
    mode: "interview",
    reconnectToken: token,
    yjsToken: token,
    stateVersion,
    isImportEnabled: false,
  };
}

function interviewSync(stateVersion: number, overrides: Partial<RoomState> = {}): RoomState {
  return syncAt(stateVersion, {
    mode: "interview",
    problemId: "p1",
    users: [
      { id: "user-1", displayName: "Alice", role: "interviewer", connected: true },
      { id: "user-2", displayName: "Bob", role: "candidate", connected: true },
    ],
    ...overrides,
  });
}

/**
 * A problem load as this release's server sends it: no `solution` key, only `hasSolution`.
 * `extra` lets a test send an invalid or mixed problem object.
 */
function publicLoad(
  stateVersion: number,
  hasSolution: unknown,
  extra: Record<string, unknown> = {},
): ProblemLoadedPayload {
  const loaded = problemLoadedAt(stateVersion, "p1");
  const { solution: _dropped, ...problem } = loaded.problem as typeof loaded.problem & {
    solution?: unknown;
  };
  return {
    ...loaded,
    problem: { ...problem, hasSolution, ...extra },
  } as unknown as ProblemLoadedPayload;
}

function joinAsInterviewerWith(load: ProblemLoadedPayload) {
  act(() => {
    mocks.socket.trigger("connect");
    mocks.socket.trigger(SocketEvents.USER_JOINED, ownJoin(1));
    mocks.socket.trigger(SocketEvents.ROOM_SYNC, interviewSync(2));
    mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, load);
  });
}

function showSolutionButton() {
  return screen.getByRole("button", { name: /^show solution$/i });
}

beforeEach(() => {
  sessionStorage.setItem("displayName", "Alice");
});

afterEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  mocks.socket.reset();
});

describe("AC-XD1d: Show solution reads hasSolution", () => {
  it("is enabled when the load says hasSolution true, though it carries no solution text", () => {
    renderSolver();
    joinAsInterviewerWith(publicLoad(2, true));

    expect(showSolutionButton()).toBeEnabled();
    expect(showSolutionButton()).not.toHaveAttribute("title", NO_SOLUTION_TOOLTIP);
  });

  it("turns off while a run is in progress and back on after it, with hasSolution true", () => {
    renderSolver();
    joinAsInterviewerWith(publicLoad(2, true));
    expect(showSolutionButton()).toBeEnabled();

    act(() => {
      mocks.socket.trigger(SocketEvents.ROOM_SYNC, interviewSync(3, { executionInProgress: true }));
    });
    expect(showSolutionButton()).toBeDisabled();

    act(() => {
      mocks.socket.trigger(
        SocketEvents.ROOM_SYNC,
        interviewSync(4, { executionInProgress: false }),
      );
    });
    expect(showSolutionButton()).toBeEnabled();
  });

  it("stays off with the tooltip when hasSolution is false, even if a solution string came along", () => {
    renderSolver();
    joinAsInterviewerWith(publicLoad(2, false, { solution: "stale text from an older server" }));

    expect(showSolutionButton()).toBeDisabled();
    expect(showSolutionButton()).toHaveAttribute("title", NO_SOLUTION_TOOLTIP);
  });

  it.each([
    ['the string "true"', "true"],
    ["the number 1", 1],
    ["null", null],
  ])("counts an invalid hasSolution (%s) as false (R-1)", (_label, value) => {
    renderSolver();
    joinAsInterviewerWith(publicLoad(2, value, { solution: "stale text from an older server" }));

    expect(showSolutionButton()).toBeDisabled();
    expect(showSolutionButton()).toHaveAttribute("title", NO_SOLUTION_TOOLTIP);
  });

  it("follows the newest load: true, then a switch to a problem with hasSolution false", () => {
    renderSolver();
    joinAsInterviewerWith(publicLoad(2, true));
    expect(showSolutionButton()).toBeEnabled();

    act(() => {
      mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, publicLoad(3, false));
    });

    expect(showSolutionButton()).toBeDisabled();
    expect(showSolutionButton()).toHaveAttribute("title", NO_SOLUTION_TOOLTIP);
  });
});
