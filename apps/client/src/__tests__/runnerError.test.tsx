import { ExecutionErrorType, RUNNER_UNAVAILABLE_MESSAGE, SocketEvents } from "@codeshare/shared";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockSocket } from "./utils/mock-socket.ts";
import { joinedAt, problemLoadedAt, syncAt } from "./utils/roomOrderFixtures.ts";

// AC-F8 with R-6: an execution error that isn't the user's code or a limit the user hit shows
// the fixed runner text once, in Results, with Retry and a Status link, never as a notice.
// No provider name or status code reaches the page, and the message clears on the next run.

const RUNNER_TEXT =
  "The code runner isn't available right now. Your code is safe. Try again in a minute.";

const mocks = vi.hoisted(() => ({
  socket: null as unknown as ReturnType<typeof import("./utils/mock-socket.ts").createMockSocket>,
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  passThrough: ({ children }: { children: ReactNode }) => children,
}));

vi.mock("../hooks/useSocket.ts", () => ({
  useSocket: () => ({
    socket: mocks.socket,
    connected: mocks.socket.connected,
    connectionError: null,
  }),
}));
vi.mock("../providers/SocketProvider.tsx", () => ({ SocketProvider: mocks.passThrough }));
vi.mock("../providers/YjsProvider.tsx", () => ({
  YjsProvider: mocks.passThrough,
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

import { RoomSessionPage } from "../pages/RoomSessionPage.tsx";
import { SolverPage } from "../pages/SolverPage.tsx";

mocks.socket = createMockSocket();

function renderRoom() {
  return render(
    <MemoryRouter initialEntries={["/room/abc-xyz/session/solve"]}>
      <Routes>
        <Route path="/room/:roomCode/session" element={<RoomSessionPage />}>
          <Route path="solve" element={<SolverPage />} />
        </Route>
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

let version = 10;

function nextVersion() {
  version += 1;
  return version;
}

function startRun() {
  act(() => {
    mocks.socket.trigger(SocketEvents.EXECUTION_STARTED, {
      executionType: "run",
      startedBy: "Alice",
      executionStaleInMs: 30_000,
      stateVersion: nextVersion(),
    });
  });
}

function failRun(errorType: ExecutionErrorType, message: string) {
  act(() => {
    mocks.socket.trigger(SocketEvents.EXECUTION_ERROR, {
      errorType,
      message,
      stateVersion: nextVersion(),
    });
  });
}

function finishRun() {
  act(() => {
    mocks.socket.trigger(SocketEvents.EXECUTION_RESULT, {
      type: "run",
      passed: 1,
      total: 1,
      cases: [{ index: 0, passed: true, input: "n = 1", expected: "1", got: "1", elapsedMs: 3 }],
      userStdout: "",
      stateVersion: nextVersion(),
    });
  });
}

/** Clicks Run, then the server starts the run and it fails with a runner error. */
async function runAndHitRunnerError(message = RUNNER_TEXT) {
  const user = userEvent.setup();
  await user.click(screen.getByTestId("run-code-button"));
  startRun();
  failRun(ExecutionErrorType.RUNNER_UNAVAILABLE, message);
  return user;
}

/** Tests run without CSS, so the overlay is found by its positioning class. */
function isInOverlay(element: HTMLElement) {
  let node: HTMLElement | null = element;
  while (node) {
    if (node.classList.contains("fixed") || node.classList.contains("absolute")) return true;
    node = node.parentElement;
  }
  return false;
}

function emittedRuns() {
  return mocks.socket.emit.mock.calls.filter(([event]) => event === SocketEvents.CODE_RUN).length;
}

beforeEach(() => {
  sessionStorage.setItem("displayName", "Alice");
});

afterEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  mocks.socket.reset();
});

describe("AC-F8: runner error in Results", () => {
  it("uses the shared fixed text", () => {
    expect(RUNNER_UNAVAILABLE_MESSAGE).toBe(RUNNER_TEXT);
    renderRoom();
    joinWithProblem();
    failRun(ExecutionErrorType.RUNNER_UNAVAILABLE, RUNNER_UNAVAILABLE_MESSAGE);

    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
  });

  it("shows the runner text once, in Results, and not as a notice", async () => {
    renderRoom();
    joinWithProblem();
    await runAndHitRunnerError();

    const shown = screen.getAllByText(RUNNER_TEXT, { exact: false });
    expect(shown).toHaveLength(1);
    expect(screen.getByTestId("results-panel")).toContainElement(shown[0]);
    expect(isInOverlay(shown[0])).toBe(false);
    expect(screen.queryByTestId("room-error-notice")).toBeNull();
  });

  it("offers a Retry button and a link to the Status page in Results", async () => {
    renderRoom();
    joinWithProblem();
    await runAndHitRunnerError();

    const results = screen.getByTestId("results-panel");
    expect(within(results).getByRole("button", { name: /retry/i })).toBeInTheDocument();
    const status = within(results).getByRole("link", { name: /status/i });
    expect(status).toHaveAttribute("href", "/status");
  });

  it("keeps a limit the user hit as its own error, without Retry, then shows Retry for a runner error", async () => {
    renderRoom();
    joinWithProblem();
    const user = userEvent.setup();
    await user.click(screen.getByTestId("run-code-button"));
    startRun();
    failRun(ExecutionErrorType.TIMEOUT, "Time limit exceeded.");

    expect(
      within(screen.getByTestId("results-panel")).getByText("Time limit exceeded.", {
        exact: false,
      }),
    ).toBeInTheDocument();
    expect(screen.queryByText(RUNNER_TEXT, { exact: false })).toBeNull();
    expect(screen.queryByRole("button", { name: /retry/i })).toBeNull();

    startRun();
    failRun(ExecutionErrorType.RUNNER_UNAVAILABLE, RUNNER_TEXT);

    expect(screen.queryByText("Time limit exceeded.", { exact: false })).toBeNull();
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
  });

  it("shows only the fixed text when a runner error carries provider details", async () => {
    renderRoom();
    joinWithProblem();
    await runAndHitRunnerError("Judge0 responded with HTTP 503 Service Unavailable");

    expect(screen.getAllByText(RUNNER_TEXT, { exact: false })).toHaveLength(1);
    const pageText = document.body.textContent ?? "";
    expect(pageText).not.toMatch(/judge0/i);
    expect(pageText).not.toContain("503");
    expect(pageText).not.toMatch(/service unavailable/i);
  });

  it("runs the code again on Retry, and the message clears on the next run", async () => {
    renderRoom();
    joinWithProblem();
    const user = await runAndHitRunnerError();
    const runsBefore = emittedRuns();

    await user.click(screen.getByRole("button", { name: /retry/i }));

    expect(emittedRuns()).toBe(runsBefore + 1);

    startRun();
    expect(screen.queryByText(RUNNER_TEXT, { exact: false })).toBeNull();
    finishRun();

    expect(screen.queryByText(RUNNER_TEXT, { exact: false })).toBeNull();
    expect(screen.queryByRole("button", { name: /retry/i })).toBeNull();
    expect(screen.getByText("1/1 passed")).toBeInTheDocument();
  });

  it("clears the message when the partner starts the next run", async () => {
    renderRoom();
    joinWithProblem();
    await runAndHitRunnerError();
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();

    act(() => {
      mocks.socket.trigger(SocketEvents.EXECUTION_STARTED, {
        executionType: "submit",
        startedBy: "Bob",
        executionStaleInMs: 30_000,
        stateVersion: nextVersion(),
      });
    });

    expect(screen.queryByText(RUNNER_TEXT, { exact: false })).toBeNull();
    expect(screen.queryByRole("button", { name: /retry/i })).toBeNull();
  });
});
