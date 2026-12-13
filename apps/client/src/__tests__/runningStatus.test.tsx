import { SocketEvents } from "@codeshare/shared";
import { act, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockSocket } from "./utils/mock-socket.ts";
import { joinedAt, problemLoadedAt, syncAt } from "./utils/roomOrderFixtures.ts";

// AC-F57 with R-3 and R-11: while code runs, the Solver's status says who started it and which
// action, and a person who joins during the run sees the same text from room state.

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

/** Alice and Bob are in the room with a problem loaded. */
function joinWithProblem() {
  act(() => {
    mocks.socket.trigger("connect");
    mocks.socket.trigger(SocketEvents.USER_JOINED, joinedAt(1, true));
    mocks.socket.trigger(SocketEvents.USER_JOINED, joinedAt(2, false));
    mocks.socket.trigger(SocketEvents.ROOM_SYNC, syncAt(3, { problemId: "p1" }));
    mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, problemLoadedAt(3, "p1"));
  });
}

beforeEach(() => {
  sessionStorage.setItem("displayName", "Alice");
});

afterEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  mocks.socket.reset();
});

describe("AC-F57: who is running", () => {
  it("says who started a run of the visible tests", () => {
    renderSolver();
    joinWithProblem();

    act(() => {
      mocks.socket.trigger(SocketEvents.EXECUTION_STARTED, {
        executionType: "run",
        startedBy: "Alex",
        executionStaleInMs: 30_000,
        stateVersion: 4,
      });
    });

    expect(screen.getByText("Alex is running visible tests...")).toBeInTheDocument();
  });

  it("says who started a submit", () => {
    renderSolver();
    joinWithProblem();

    act(() => {
      mocks.socket.trigger(SocketEvents.EXECUTION_STARTED, {
        executionType: "submit",
        startedBy: "Alex",
        executionStaleInMs: 30_000,
        stateVersion: 4,
      });
    });

    expect(screen.getByText("Alex is submitting...")).toBeInTheDocument();
  });

  it.each([
    ["run", "Blair is running visible tests..."],
    ["submit", "Blair is submitting..."],
  ] as const)("shows the same text for a %s to a person who joins during it", (executionType, text) => {
    renderSolver();

    act(() => {
      mocks.socket.trigger("connect");
      mocks.socket.trigger(SocketEvents.USER_JOINED, joinedAt(1, true));
      mocks.socket.trigger(
        SocketEvents.ROOM_SYNC,
        syncAt(2, {
          problemId: "p1",
          executionInProgress: true,
          executionStaleInMs: 30_000,
          executionStartedBy: { displayName: "Blair", executionType },
        }),
      );
      mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, problemLoadedAt(2, "p1"));
    });

    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it("clears the status once the run's result arrives", () => {
    renderSolver();
    joinWithProblem();

    act(() => {
      mocks.socket.trigger(SocketEvents.EXECUTION_STARTED, {
        executionType: "run",
        startedBy: "Alex",
        executionStaleInMs: 30_000,
        stateVersion: 4,
      });
    });
    expect(screen.getByText("Alex is running visible tests...")).toBeInTheDocument();

    act(() => {
      mocks.socket.trigger(SocketEvents.EXECUTION_RESULT, {
        type: "run",
        passed: 1,
        total: 1,
        cases: [{ index: 0, passed: true, elapsedMs: 5 }],
        userStdout: "",
        stateVersion: 5,
      });
    });

    expect(screen.queryByText(/is running visible tests/)).not.toBeInTheDocument();
  });

  it("renders the starter's name as text, never as HTML (R-11)", () => {
    renderSolver();
    joinWithProblem();

    act(() => {
      mocks.socket.trigger(SocketEvents.EXECUTION_STARTED, {
        executionType: "submit",
        startedBy: "<em>Alex</em>",
        executionStaleInMs: 30_000,
        stateVersion: 4,
      });
    });

    const status = screen.getByText("<em>Alex</em> is submitting...");
    expect(status.querySelector("em")).toBeNull();
  });
});
