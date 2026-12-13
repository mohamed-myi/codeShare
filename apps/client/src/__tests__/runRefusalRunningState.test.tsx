import { SocketEvents } from "@codeshare/shared";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockSocket } from "./utils/mock-socket.ts";
import { joinedAt, problemLoadedAt, setupOrderedRoom, syncAt } from "./utils/roomOrderFixtures.ts";

// AC-L43b: in the race, the server sends the refused person a refusal with isRunStillActive: true
// and no stateVersion. The refused person keeps the running state from the starter's
// execution:started until the run ends. When the refusal arrives first (across instances), the
// refusal text shows until execution:started arrives, and that execution:started still applies.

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

const REFUSAL = {
  errorType: "room_limit",
  message: "Bob is already running the code.",
  isRunStillActive: true,
} as const;

// The refused claim's commit came after the start, so the start has the lower version.
const STARTED_BY_BOB = {
  executionType: "run",
  startedBy: "Bob",
  executionStaleInMs: 30_000,
  stateVersion: 4,
} as const;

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

function joinWithProblem() {
  act(() => {
    mocks.socket.trigger("connect");
    mocks.socket.trigger(SocketEvents.USER_JOINED, joinedAt(1, true));
    mocks.socket.trigger(SocketEvents.USER_JOINED, joinedAt(2, false));
    mocks.socket.trigger(SocketEvents.ROOM_SYNC, syncAt(3, { problemId: "p1" }));
    mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, problemLoadedAt(3, "p1"));
  });
}

function runButton(): HTMLElement {
  return screen.getByRole("button", { name: /^run/i });
}

function submitButton(): HTMLElement {
  return screen.getByRole("button", { name: /^submit/i });
}

beforeEach(() => {
  sessionStorage.setItem("displayName", "Alice");
});

afterEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  mocks.socket.reset();
});

describe("a refused racing run keeps the starter's running state (AC-L43b)", () => {
  it("keeps the lock and the starter's name when the refusal follows execution:started", () => {
    renderSolver();
    joinWithProblem();

    act(() => {
      mocks.socket.trigger(SocketEvents.EXECUTION_STARTED, STARTED_BY_BOB);
      mocks.socket.trigger(SocketEvents.EXECUTION_ERROR, REFUSAL);
    });

    expect(screen.getByText("Bob is running visible tests...")).toBeInTheDocument();
    expect(runButton()).toBeDisabled();
    expect(submitButton()).toBeDisabled();
  });

  it("shows the refusal text first, then applies the later execution:started", () => {
    renderSolver();
    joinWithProblem();
    // Alice pressed Run, which brings Results forward.
    fireEvent.click(runButton());
    expect(mocks.socket.emit).toHaveBeenCalledWith(SocketEvents.CODE_RUN);

    act(() => {
      mocks.socket.trigger(SocketEvents.EXECUTION_ERROR, REFUSAL);
    });
    expect(screen.getByText("Bob is already running the code.")).toBeInTheDocument();

    act(() => {
      mocks.socket.trigger(SocketEvents.EXECUTION_STARTED, STARTED_BY_BOB);
    });

    expect(screen.getByText("Bob is running visible tests...")).toBeInTheDocument();
    expect(screen.queryByText("Bob is already running the code.")).not.toBeInTheDocument();
    expect(runButton()).toBeDisabled();
    expect(submitButton()).toBeDisabled();
  });

  it("unlocks when the starter's run ends", () => {
    renderSolver();
    joinWithProblem();

    act(() => {
      mocks.socket.trigger(SocketEvents.EXECUTION_STARTED, STARTED_BY_BOB);
      mocks.socket.trigger(SocketEvents.EXECUTION_ERROR, REFUSAL);
      mocks.socket.trigger(SocketEvents.EXECUTION_RESULT, {
        passed: 1,
        total: 1,
        results: [],
        stateVersion: 6,
      });
    });

    expect(screen.queryByText("Bob is running visible tests...")).not.toBeInTheDocument();
    expect(runButton()).toBeEnabled();
  });
});

describe("bindings and reducer for the refusal (AC-L43b)", () => {
  it("keeps the lock and the starter after an unversioned refusal and a lower-versioned start", () => {
    const room = setupOrderedRoom();
    room.handlers.onRoomSync(syncAt(3));

    room.handlers.onExecutionStarted(STARTED_BY_BOB);
    room.handlers.onExecutionError(REFUSAL);

    expect(room.state().executionInProgress).toBe(true);
    expect(room.state().executionStartedBy).toEqual({ displayName: "Bob", executionType: "run" });
  });

  it("applies a start that arrives after the refusal", () => {
    const room = setupOrderedRoom();
    room.handlers.onRoomSync(syncAt(3));

    room.handlers.onExecutionError(REFUSAL);
    expect(room.state().executionInProgress).toBe(false);
    expect(room.state().lastError).toBe("Bob is already running the code.");

    room.handlers.onExecutionStarted(STARTED_BY_BOB);

    expect(room.state().executionInProgress).toBe(true);
    expect(room.state().executionStartedBy).toEqual({ displayName: "Bob", executionType: "run" });
    expect(room.state().lastError).toBeNull();
  });
});
