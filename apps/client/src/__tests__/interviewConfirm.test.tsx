import { type RoomState, SocketEvents, type UserJoinedPayload } from "@codeshare/shared";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockSocket } from "./utils/mock-socket.ts";
import { problemLoadedAt, syncAt } from "./utils/roomOrderFixtures.ts";

// t14-interview-confirm: AC-F9 (Show solution, its confirm step and the candidate's notice),
// AC-F42 (End interview confirm step), AC-F40 (the "AI interviewer" tab) and AC-F58 (no
// "Interview Mode" badge), with R-4 (the client hides the controls from the candidate; the
// server's role checks stay in place) and R-7 (both confirms use the shared dialog).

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

type Role = "interviewer" | "candidate";

const SOLUTION = "def two_sum(nums, target):\n    return [0, 1]";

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

function interviewJoin(stateVersion: number, isOwn: boolean, role: Role): UserJoinedPayload {
  const token = isOwn ? "b".repeat(32) : "";
  return {
    userId: isOwn ? "user-1" : "user-2",
    displayName: isOwn ? "Alice" : "Bob",
    role,
    mode: "interview",
    reconnectToken: token,
    yjsToken: token,
    stateVersion,
    isImportEnabled: false,
  };
}

function interviewSync(
  stateVersion: number,
  ownRole: Role,
  overrides: Partial<RoomState> = {},
): RoomState {
  const partnerRole: Role = ownRole === "interviewer" ? "candidate" : "interviewer";
  return syncAt(stateVersion, {
    mode: "interview",
    problemId: "p1",
    users: [
      { id: "user-1", displayName: "Alice", role: ownRole, connected: true },
      { id: "user-2", displayName: "Bob", role: partnerRole, connected: true },
    ],
    ...overrides,
  });
}

function problemWithSolution(stateVersion: number) {
  const loaded = problemLoadedAt(stateVersion, "p1");
  return { ...loaded, problem: { ...loaded.problem, solution: SOLUTION } };
}

/** This user joins an interview room as `role`, with a problem that has a solution. */
function joinInterview(role: Role) {
  const partnerRole: Role = role === "interviewer" ? "candidate" : "interviewer";
  act(() => {
    mocks.socket.trigger("connect");
    mocks.socket.trigger(SocketEvents.USER_JOINED, interviewJoin(1, true, role));
    mocks.socket.trigger(SocketEvents.USER_JOINED, interviewJoin(2, false, partnerRole));
    mocks.socket.trigger(SocketEvents.ROOM_SYNC, interviewSync(3, role));
    mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, problemWithSolution(3));
  });
}

/** The AI interviewer comes on, which brings its tab to the front. */
function startAiInterviewer() {
  act(() => {
    mocks.socket.trigger(SocketEvents.INTERVIEWER_STATE, {
      enabled: true,
      phase: "coding",
      interventionsUsed: 0,
      interventionLimit: 5,
      transcript: [],
      stateVersion: 4,
    });
  });
}

function emitted(event: string) {
  return mocks.socket.emit.mock.calls.filter(([name]) => name === event);
}

function confirmButtonIn(dialog: HTMLElement) {
  const buttons = within(dialog)
    .getAllByRole("button")
    .filter((button) => !/cancel|close|dismiss/i.test(button.textContent ?? ""))
    .filter((button) => !/cancel|close|dismiss/i.test(button.getAttribute("aria-label") ?? ""));
  expect(buttons).toHaveLength(1);
  return buttons[0];
}

function cancelButtonIn(dialog: HTMLElement) {
  return within(dialog).getByRole("button", { name: /cancel/i });
}

/** Every element a person can activate to pick a Solver results tab. */
function resultsTabControls() {
  return [...screen.queryAllByRole("tab"), ...screen.queryAllByRole("button")];
}

function accessibleText(element: HTMLElement) {
  return (element.getAttribute("aria-label") ?? element.textContent ?? "").trim();
}

beforeEach(() => {
  sessionStorage.setItem("displayName", "Alice");
});

afterEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  mocks.socket.reset();
});

describe("AC-F9: Show solution", () => {
  it('names the interviewer\'s control "Show solution", not "Reveal"', () => {
    renderSolver();
    joinInterview("interviewer");

    expect(screen.getByRole("button", { name: /^show solution$/i })).toBeEnabled();
    expect(screen.queryByRole("button", { name: /^reveal$/i })).not.toBeInTheDocument();
  });

  it("asks before showing the solution and sends nothing until confirmed", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");

    await user.click(screen.getByRole("button", { name: /^show solution$/i }));

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("Show the solution to the candidate?");
    expect(dialog.textContent).toMatch(/This can['’]t be undone\./);
    expect(emitted(SocketEvents.SOLUTION_REVEAL)).toHaveLength(0);
  });

  it("sends the request once after confirm and closes the dialog", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");

    await user.click(screen.getByRole("button", { name: /^show solution$/i }));
    await user.click(confirmButtonIn(screen.getByRole("dialog")));

    expect(emitted(SocketEvents.SOLUTION_REVEAL)).toHaveLength(1);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("sends nothing when the interviewer cancels", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");

    await user.click(screen.getByRole("button", { name: /^show solution$/i }));
    await user.click(cancelButtonIn(screen.getByRole("dialog")));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(emitted(SocketEvents.SOLUTION_REVEAL)).toHaveLength(0);
  });

  it("sends nothing when the interviewer presses Escape (R-7)", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");

    await user.click(screen.getByRole("button", { name: /^show solution$/i }));
    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(emitted(SocketEvents.SOLUTION_REVEAL)).toHaveLength(0);
  });

  it("uses the shared confirm dialog, named by its heading (R-7)", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");

    await user.click(screen.getByRole("button", { name: /^show solution$/i }));

    const dialog = screen.getByTestId("confirm-dialog");
    expect(dialog).toHaveAttribute("role", "dialog");
    expect(dialog).toHaveAccessibleName(/solution/i);
  });

  it("keeps Show solution off when the problem has no stored solution", () => {
    renderSolver();
    act(() => {
      mocks.socket.trigger("connect");
      mocks.socket.trigger(SocketEvents.USER_JOINED, interviewJoin(1, true, "interviewer"));
      mocks.socket.trigger(SocketEvents.ROOM_SYNC, interviewSync(2, "interviewer"));
      mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, problemLoadedAt(2, "p1"));
    });

    expect(screen.getByRole("button", { name: /^show solution$/i })).toBeDisabled();
  });

  it("gives the candidate no control to show it, then a notice once it is shown (R-4, R-13)", () => {
    renderSolver();
    joinInterview("candidate");

    expect(screen.queryByRole("button", { name: /show solution/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^reveal$/i })).not.toBeInTheDocument();
    // The join alone is no reason for a notice.
    expect(within(screen.getByRole("status")).queryByText(/solution/i)).not.toBeInTheDocument();

    act(() => {
      mocks.socket.trigger(SocketEvents.SOLUTION_REVEALED, {
        solution: SOLUTION,
        problemId: "p1",
        stateVersion: 4,
      });
    });

    const politeRegion = screen.getByRole("status");
    expect(within(politeRegion).getByText(/solution/i)).toBeInTheDocument();
  });

  it("shows the candidate 1 notice, ignoring an invalid solution payload", () => {
    renderSolver();
    joinInterview("candidate");

    act(() => {
      mocks.socket.trigger(SocketEvents.SOLUTION_REVEALED, { solution: 42, stateVersion: 4 });
      mocks.socket.trigger(SocketEvents.SOLUTION_REVEALED, {
        solution: SOLUTION,
        problemId: "p1",
        stateVersion: 4,
      });
    });

    expect(within(screen.getByRole("status")).getAllByText(/solution/i)).toHaveLength(1);
  });
});

describe("AC-F42: End interview", () => {
  it("asks before ending and sends nothing until confirmed", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");
    startAiInterviewer();

    await user.click(screen.getByRole("button", { name: /^end interview$/i }));

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("End the interview and create the scorecard?");
    expect(emitted(SocketEvents.INTERVIEWER_END)).toHaveLength(0);
  });

  it("ends the interview once after confirm and closes the dialog", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");
    startAiInterviewer();

    await user.click(screen.getByRole("button", { name: /^end interview$/i }));
    await user.click(confirmButtonIn(screen.getByRole("dialog")));

    expect(emitted(SocketEvents.INTERVIEWER_END)).toHaveLength(1);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("sends nothing when the interviewer cancels", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");
    startAiInterviewer();

    await user.click(screen.getByRole("button", { name: /^end interview$/i }));
    await user.click(cancelButtonIn(screen.getByRole("dialog")));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(emitted(SocketEvents.INTERVIEWER_END)).toHaveLength(0);
  });

  it("sends nothing when the interviewer presses Escape (R-7)", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");
    startAiInterviewer();

    await user.click(screen.getByRole("button", { name: /^end interview$/i }));
    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(emitted(SocketEvents.INTERVIEWER_END)).toHaveLength(0);
  });

  it("uses the shared confirm dialog, named by its heading (R-7)", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");
    startAiInterviewer();

    await user.click(screen.getByRole("button", { name: /^end interview$/i }));

    const dialog = screen.getByTestId("confirm-dialog");
    expect(dialog).toHaveAttribute("role", "dialog");
    expect(dialog).toHaveAccessibleName(/interview|scorecard/i);
  });
});

describe('AC-F40: the "AI interviewer" tab', () => {
  it.each([
    "interviewer",
    "candidate",
  ] as const)('names the AI tab "AI interviewer" for the %s', (role) => {
    renderSolver();
    joinInterview(role);
    startAiInterviewer();
    if (role === "candidate") {
      // R-4: End interview stays the interviewer's control.
      expect(screen.queryByRole("button", { name: /end interview/i })).not.toBeInTheDocument();
    }

    const named = resultsTabControls().filter((element) =>
      /^AI interviewer\b/.test(accessibleText(element)),
    );
    expect(named).toHaveLength(1);
    const oldName = resultsTabControls().filter((element) =>
      /^Interviewer\b/.test(accessibleText(element)),
    );
    expect(oldName).toHaveLength(0);
  });

  it('names the AI tab "AI interviewer" in a Collaboration room too', () => {
    renderSolver();
    act(() => {
      mocks.socket.trigger("connect");
      mocks.socket.trigger(SocketEvents.ROOM_SYNC, syncAt(1, { problemId: "p1" }));
      mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, problemLoadedAt(1, "p1"));
    });

    const named = resultsTabControls().filter((element) =>
      /^AI interviewer\b/.test(accessibleText(element)),
    );
    expect(named).toHaveLength(1);
  });
});

describe('AC-F58: no "Interview Mode" badge', () => {
  it.each([
    "interviewer",
    "candidate",
  ] as const)("shows the %s the toolbar without the badge", (role) => {
    renderSolver();
    joinInterview(role);

    const toolbar = screen.getByTestId("editor-command-bar");
    expect(within(toolbar).getByRole("button", { name: /run/i })).toBeInTheDocument();
    expect(within(toolbar).queryByText(/interview mode/i)).not.toBeInTheDocument();
    expect(screen.queryByText("Interview Mode")).not.toBeInTheDocument();
    expect(screen.queryByTestId("interview-mode-badge")).not.toBeInTheDocument();
  });
});
