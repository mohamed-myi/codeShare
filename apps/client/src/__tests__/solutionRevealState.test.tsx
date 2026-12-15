import {
  type ProblemLoadedPayload,
  type RoomState,
  SocketEvents,
  type UserJoinedPayload,
} from "@codeshare/shared";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockSocket } from "./utils/mock-socket.ts";
import { problemLoadedAt, syncAt } from "./utils/roomOrderFixtures.ts";

// d02-solution-reveal-state: AC-M4b (a reload shows the shown solution, with no notice),
// AC-M4c (a switch hides it), AC-L52a ("Solution shown", and an open confirm closes) and AC-XD6
// (the notice goes to the candidate only), with R-1 (isSolutionShown and the join's solution are
// checked with Zod; invalid counts as not shown), R-13 and R-22 (join data makes no notice).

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
vi.mock("react-resizable-panels", () => import("./utils/mockResizablePanels.tsx"));

import { SolverPage } from "../pages/SolverPage.tsx";
import { NoticeProvider } from "../providers/NoticeProvider.tsx";
import { RoomProvider } from "../providers/RoomProvider.tsx";

mocks.socket = createMockSocket();

type Role = "interviewer" | "candidate";

const SOLUTION = "def two_sum(nums, target):\n    seen = {}  # SECRET-SHOWN";
const NOTICE = /the interviewer showed the solution/i;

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

function ownJoin(stateVersion: number, role: Role): UserJoinedPayload {
  const token = "b".repeat(32);
  return {
    userId: "user-1",
    displayName: "Alice",
    role,
    mode: "interview",
    reconnectToken: token,
    yjsToken: token,
    stateVersion,
    isImportEnabled: false,
  };
}

function partnerJoin(stateVersion: number, role: Role): UserJoinedPayload {
  return {
    userId: "user-2",
    displayName: "Bob",
    role,
    mode: "interview",
    reconnectToken: "",
    yjsToken: "",
    stateVersion,
    isImportEnabled: false,
  };
}

function otherRole(role: Role): Role {
  return role === "interviewer" ? "candidate" : "interviewer";
}

/** Room state as this release sends it; `isSolutionShown` is passed as is, valid or not. */
function interviewSync(
  stateVersion: number,
  ownRole: Role,
  extra: { problemId?: string; isSolutionShown?: unknown } = {},
): RoomState {
  const { problemId = "p1", ...rest } = extra;
  return {
    ...syncAt(stateVersion, {
      mode: "interview",
      problemId,
      users: [
        { id: "user-1", displayName: "Alice", role: ownRole, connected: true },
        { id: "user-2", displayName: "Bob", role: otherRole(ownRole), connected: true },
      ],
    }),
    ...rest,
  } as RoomState;
}

/** A problem load with a stored solution; `solution` is the join's top-level text, if any. */
function loadOf(stateVersion: number, problemId = "p1", solution?: unknown): ProblemLoadedPayload {
  const loaded = problemLoadedAt(stateVersion, problemId);
  return {
    ...loaded,
    problem: { ...loaded.problem, hasSolution: true },
    ...(solution === undefined ? {} : { solution }),
  } as unknown as ProblemLoadedPayload;
}

/** A join, reload or reconnect: own user:joined, the partner, room state, then the load. */
function joinAs(role: Role, sync: RoomState, load: ProblemLoadedPayload) {
  act(() => {
    mocks.socket.trigger("connect");
    mocks.socket.trigger(SocketEvents.USER_JOINED, ownJoin(1, role));
    mocks.socket.trigger(SocketEvents.USER_JOINED, partnerJoin(2, otherRole(role)));
    mocks.socket.trigger(SocketEvents.ROOM_SYNC, sync);
    mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, load);
  });
}

/** A reload after the solution was shown for p1. */
function reloadAfterReveal(role: Role) {
  joinAs(role, interviewSync(3, role, { isSolutionShown: true }), loadOf(3, "p1", SOLUTION));
}

/** A join before any reveal. */
function joinBeforeReveal(role: Role) {
  joinAs(role, interviewSync(3, role, { isSolutionShown: false }), loadOf(3));
}

function liveReveal(stateVersion = 4, problemId = "p1") {
  act(() => {
    mocks.socket.trigger(SocketEvents.SOLUTION_REVEALED, {
      solution: SOLUTION,
      problemId,
      stateVersion,
    });
  });
}

function solutionSection() {
  return screen.queryByTestId("solution-panel");
}

function noticeTexts(): string {
  return [...screen.queryAllByRole("status"), ...screen.queryAllByRole("alert")]
    .map((region) => region.textContent ?? "")
    .join("\n");
}

function solutionShownButton() {
  return screen.queryByRole("button", { name: /^solution shown$/i });
}

function showSolutionButton() {
  return screen.queryByRole("button", { name: /^show solution$/i });
}

beforeEach(() => {
  sessionStorage.setItem("displayName", "Alice");
});

afterEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  mocks.socket.reset();
});

describe("AC-M4b: a reload shows the shown solution, with no notice", () => {
  it("shows the candidate the Solution section with the text after a reload", () => {
    renderSolver();
    reloadAfterReveal("candidate");

    expect(solutionSection()).toHaveTextContent("SECRET-SHOWN");
    expect(noticeTexts()).not.toMatch(NOTICE);
  });

  it("shows the interviewer the Solution section with the text after a reload", () => {
    renderSolver();
    reloadAfterReveal("interviewer");

    expect(solutionSection()).toHaveTextContent("SECRET-SHOWN");
    expect(noticeTexts()).not.toMatch(NOTICE);
  });

  it("shows no Solution section when the join's solution is not a string (R-1)", () => {
    renderSolver();
    joinAs(
      "interviewer",
      interviewSync(3, "interviewer", { isSolutionShown: true }),
      loadOf(3, "p1", 42),
    );

    expect(solutionSection()).not.toBeInTheDocument();
    expect(screen.queryByText("42")).not.toBeInTheDocument();
    // Room state still says it was shown, so the button stays off.
    expect(solutionShownButton()).toBeDisabled();
  });
});

describe('AC-L52a: the interviewer\'s button reads "Solution shown"', () => {
  it("is disabled and reads Solution shown after a reload", () => {
    renderSolver();
    reloadAfterReveal("interviewer");

    expect(solutionShownButton()).toBeDisabled();
    expect(showSolutionButton()).not.toBeInTheDocument();
  });

  it("is disabled and reads Solution shown once the live reveal arrives", () => {
    renderSolver();
    joinBeforeReveal("interviewer");
    expect(showSolutionButton()).toBeEnabled();
    showSolutionButton()?.focus();

    liveReveal(4);

    expect(screen.getByRole("heading", { name: "Solution" })).toHaveFocus();
    expect(solutionShownButton()).toBeDisabled();
    expect(showSolutionButton()).not.toBeInTheDocument();

    // A later room state that still says it's shown keeps the text and the label.
    act(() => {
      mocks.socket.trigger(
        SocketEvents.ROOM_SYNC,
        interviewSync(5, "interviewer", { isSolutionShown: true }),
      );
    });
    expect(solutionSection()).toHaveTextContent("SECRET-SHOWN");
    expect(solutionShownButton()).toBeDisabled();
  });

  it("treats an invalid isSolutionShown as not shown (R-1)", () => {
    renderSolver();
    reloadAfterReveal("interviewer");
    expect(solutionShownButton()).toBeDisabled();

    act(() => {
      mocks.socket.trigger(
        SocketEvents.ROOM_SYNC,
        interviewSync(4, "interviewer", { isSolutionShown: "yes" }),
      );
    });

    expect(showSolutionButton()).toBeEnabled();
    expect(solutionShownButton()).not.toBeInTheDocument();
  });

  it("closes an open Show solution confirm when the solution becomes shown", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinBeforeReveal("interviewer");
    const button = showSolutionButton();
    if (!button) throw new Error("Show solution button missing");
    await user.click(button);
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    liveReveal(4);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("closes an open Show solution confirm when room state says the solution is shown", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinBeforeReveal("interviewer");
    const button = showSolutionButton();
    if (!button) throw new Error("Show solution button missing");
    await user.click(button);
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    act(() => {
      mocks.socket.trigger(
        SocketEvents.ROOM_SYNC,
        interviewSync(4, "interviewer", { isSolutionShown: true }),
      );
    });

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(solutionShownButton()).toBeDisabled();
  });
});

describe("AC-M4c: a switch hides the solution again", () => {
  it("removes the Solution section and brings back Show solution on a switch", () => {
    renderSolver();
    reloadAfterReveal("interviewer");
    expect(solutionSection()).toBeInTheDocument();

    act(() => {
      mocks.socket.trigger(
        SocketEvents.ROOM_SYNC,
        interviewSync(4, "interviewer", { problemId: "p2", isSolutionShown: false }),
      );
      mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, loadOf(4, "p2"));
    });

    expect(solutionSection()).not.toBeInTheDocument();
    expect(showSolutionButton()).toBeEnabled();
    expect(solutionShownButton()).not.toBeInTheDocument();
  });

  it("removes the Solution section for the candidate on a switch load alone", () => {
    renderSolver();
    reloadAfterReveal("candidate");
    expect(solutionSection()).toBeInTheDocument();

    act(() => {
      mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, loadOf(4, "p2"));
    });

    expect(solutionSection()).not.toBeInTheDocument();
  });
});

describe("AC-XD6: the reveal notice goes to the candidate only", () => {
  it("gives the interviewer no notice for the live reveal", () => {
    renderSolver();
    joinBeforeReveal("interviewer");

    liveReveal(4);

    expect(solutionSection()).toHaveTextContent("SECRET-SHOWN");
    expect(noticeTexts()).not.toMatch(NOTICE);
  });

  it("gives the interviewer no notice when the reveal arrives before any room state", () => {
    renderSolver();
    act(() => {
      mocks.socket.trigger("connect");
      mocks.socket.trigger(SocketEvents.USER_JOINED, ownJoin(1, "interviewer"));
      mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, loadOf(1));
    });

    liveReveal(2);

    expect(noticeTexts()).not.toMatch(NOTICE);
  });
});
