import {
  type InterviewerHistoryPayload,
  type RoomState,
  type Scorecard,
  SocketEvents,
  type UserJoinedPayload,
} from "@codeshare/shared";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockSocket } from "./utils/mock-socket.ts";
import { resetMockResizablePanels } from "./utils/mockResizablePanels.tsx";
import { problemLoadedAt, syncAt } from "./utils/roomOrderFixtures.ts";

// d04-interviewer-rejoin at the Solver page (AC-M5a, AC-M5f, AC-M5g): after a join, the AI tab
// shows the room's chat, and "View scorecard" opens the room's last scorecard. The dialog never
// opens by itself, and a reconnect drops a chat or scorecard that no longer belongs to the room.

const mocks = vi.hoisted(() => ({
  socket: null as unknown as ReturnType<typeof import("./utils/mock-socket.ts").createMockSocket>,
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

// Re-renders on connect and disconnect, like the real hook, so `connected` follows the socket.
vi.mock("../hooks/useSocket.ts", async () => {
  const React = await import("react");
  return {
    useSocket: () => {
      const [, rerender] = React.useReducer((count: number) => count + 1, 0);
      React.useEffect(() => {
        const socket = mocks.socket;
        socket.on("connect", rerender);
        socket.on("disconnect", rerender);
        return () => {
          socket.off("connect", rerender);
          socket.off("disconnect", rerender);
        };
      }, []);
      return { socket: mocks.socket, connected: mocks.socket.connected, connectionError: null };
    },
  };
});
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

const STARTED_AT = "2026-01-01T00:00:00.000Z";

const DESKTOP_WIDTH = 1024;

function matchesAt(width: number, query: string): boolean {
  const min = /\(min-width:\s*(\d+)px\)/.exec(query);
  const max = /\(max-width:\s*(\d+)px\)/.exec(query);
  const below = /\(width\s*<\s*(\d+)px\)/.exec(query);
  if (/not all and/i.test(query)) return !matchesAt(width, query.replace(/not all and/i, ""));
  if (min) return width >= Number(min[1]);
  if (max) return width <= Number(max[1]);
  if (below) return width < Number(below[1]);
  return false;
}

function matchDesktop() {
  let width = DESKTOP_WIDTH;
  const listeners = new Set<() => void>();
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      get matches() {
        return matchesAt(width, query);
      },
      media: query,
      onchange: null,
      addEventListener: (_: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: () => false,
    })),
  );
  return (next: number) =>
    act(() => {
      width = next;
      for (const listener of listeners) listener();
    });
}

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

function trigger(event: string, payload?: unknown): void {
  act(() => {
    mocks.socket.trigger(event, payload);
  });
}

function ownJoin(stateVersion: number): UserJoinedPayload {
  return {
    userId: "user-1",
    displayName: "Alice",
    role: "candidate",
    mode: "interview",
    reconnectToken: "b".repeat(32),
    yjsToken: "b".repeat(32),
    stateVersion,
    isImportEnabled: false,
  };
}

function interviewSync(stateVersion: number): RoomState {
  return syncAt(stateVersion, {
    mode: "interview",
    problemId: "p1",
    users: [
      { id: "user-1", displayName: "Alice", role: "candidate", connected: true },
      { id: "user-2", displayName: "Bob", role: "interviewer", connected: true },
    ],
    interviewStartedAt: STARTED_AT,
    interviewEndedAt: null,
    interviewTargetMinutes: null,
    interviewElapsedMs: 60_000,
    interviewerEnabled: true,
  });
}

/** A join as the server sends it: own user:joined, room state, problem, then the history. */
function join(stateVersion: number, history?: Omit<InterviewerHistoryPayload, "stateVersion">) {
  act(() => {
    mocks.socket.trigger("connect");
    mocks.socket.trigger(SocketEvents.USER_JOINED, ownJoin(stateVersion));
    mocks.socket.trigger(SocketEvents.ROOM_SYNC, interviewSync(stateVersion));
    mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, problemLoadedAt(stateVersion, "p1"));
    if (history) {
      mocks.socket.trigger(SocketEvents.INTERVIEWER_HISTORY, { ...history, stateVersion });
    }
  });
}

const OLD_TEXT = "Walk me through your approach.";

function scorecard(): Scorecard {
  return {
    correctness: {
      score: 4,
      passed: 10,
      total: 10,
      runAttempts: 2,
      submitAttempts: 1,
      customTestsAdded: 0,
    },
    complexity: { score: 3, evidence: [] },
    codeQuality: { score: 3, evidence: [] },
    edgeCases: { score: 2, evidence: [] },
    communication: { score: 3, evidence: [] },
    summary: "Nice work.",
    strengths: [],
    improvements: [],
    problemTitle: "Two Sum",
    durationMs: 600_000,
    generatedAt: "2026-01-01T00:21:00.000Z",
  };
}

const OLD_HISTORY: Omit<InterviewerHistoryPayload, "stateVersion"> = {
  phase: "wrapped",
  transcript: [
    {
      id: "m1",
      role: "interviewer",
      text: OLD_TEXT,
      timestamp: STARTED_AT,
      authorName: "AI interviewer",
      problemId: "p1",
    },
  ],
  lastScorecard: scorecard(),
};

function chatColumn(): HTMLElement {
  return screen.getByTestId("interviewer-column");
}

beforeEach(() => {
  sessionStorage.setItem("displayName", "Alice");
  resetMockResizablePanels();
  matchDesktop();
});

afterEach(() => {
  sessionStorage.clear();
  mocks.socket.reset();
  vi.unstubAllGlobals();
});

describe("AC-M5a, AC-M5f: a reload with the AI on", () => {
  it("preserves an open scorecard when switching to the phone layout", () => {
    const resize = matchDesktop();
    renderSolver();
    join(3, OLD_HISTORY);
    trigger(SocketEvents.SCORECARD_READY, { ...scorecard(), generatedAt: "2026-01-01T00:30:00Z" });
    const dialog = screen.getByRole("dialog");
    resize(375);
    expect(screen.getByTestId("solver-action-bar")).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBe(dialog);
  });

  it('shows the chat and "View scorecard", which opens the last scorecard; no dialog opens by itself', async () => {
    const user = userEvent.setup();
    renderSolver();

    join(3, OLD_HISTORY);

    expect(within(chatColumn()).getByText(OLD_TEXT)).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(within(chatColumn()).getByRole("button", { name: /view scorecard/i }));

    expect(screen.getByRole("dialog")).toHaveTextContent("Nice work.");
  });
});

describe("AC-M5g: a reconnect without a reload after Turn off and Start", () => {
  it("shows no old message, closes the open scorecard and offers no View scorecard", () => {
    renderSolver();
    join(3, OLD_HISTORY);
    trigger(SocketEvents.SCORECARD_READY, { ...scorecard(), generatedAt: "2026-01-01T00:30:00Z" });
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    // Before the new runner's first save the server sends no history.
    join(9);

    expect(screen.queryByText(OLD_TEXT)).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /view scorecard/i })).not.toBeInTheDocument();
  });

  it("brings View scorecard back after an ordinary reconnect", () => {
    renderSolver();
    join(3, OLD_HISTORY);

    join(9, OLD_HISTORY);

    expect(within(chatColumn()).getAllByText(OLD_TEXT)).toHaveLength(1);
    expect(
      within(chatColumn()).getByRole("button", { name: /view scorecard/i }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
