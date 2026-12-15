import {
  type InterviewerMessage,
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
import { joinedAt, problemLoadedAt, syncAt } from "./utils/roomOrderFixtures.ts";

// Acceptance tests for longrun live-test-fixes task f03-ai-panel-controls, at the Solver page
// with the mock socket and a matchMedia mock on both sides of 768 px.
// AC-M17c: no "Start AI interview" after the interview ends, for any role.
// AC-XF2: with the AI off after the end, the AI tab reads "The interview has ended." for both.
// AC-M20a: "Turn off AI interviewer" in the on state's header for whoever can turn it on.
// AC-M20b: the Turn off confirm, and the off state that follows (no chat, no scorecard).
// AC-M20c: the Start confirm.
// AC-M20d: focus after the Start and Turn off confirms.
// AC-L54: per-role compiling text.
// AC-XF3: focus after the AI panel's End wraps up.
// AC-XF4: errors in the AI panel have role="alert".
// AC-NF4: the AI panel's End confirm closes when the AI turns off.
// Rules: R-4 (the candidate gets no Turn off), R-7 (shared confirm dialog), R-8 (alerts,
// accessible names), R-24 (focus never falls to the body).
// AC-M20e is checked in e2e/tests/92-ai-panel-controls.spec.ts.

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

type Role = "interviewer" | "candidate";

const NARROW_WIDTH = 700;
const DESKTOP_WIDTH = 1024;

const STARTED_AT = "2026-01-01T00:00:00.000Z";
const ENDED_AT = "2026-01-01T00:20:00.000Z";

const START_TITLE = "Start the AI interviewer?";
const TURN_OFF_TITLE = "Turn off the AI interviewer?";
const TURN_OFF_TEXT = "The chat and the scorecard are cleared for both of you.";
const START_TEXT_INTERVIEW =
  "It watches the candidate's code, asks questions, and scores the interview when it ends.";
const START_TEXT_COLLABORATION =
  "It watches your code, asks questions, and scores the session when you end it.";
const ENDED_TEXT = "The interview has ended.";

// ---------------------------------------------------------------------------
// matchMedia against a simulated width, with change events.

let viewportWidth = DESKTOP_WIDTH;
const mediaLists = new Set<() => void>();

function evaluate(query: string): boolean {
  const negated = /^\s*not all and\s+/i.exec(query);
  if (negated) return !evaluate(query.slice(negated[0].length));
  const min = /\(min-width:\s*(\d+)px\)/.exec(query);
  const max = /\(max-width:\s*(\d+)px\)/.exec(query);
  const below = /\(width\s*<\s*(\d+)px\)/.exec(query);
  if (min) return viewportWidth >= Number(min[1]);
  if (max) return viewportWidth <= Number(max[1]);
  if (below) return viewportWidth < Number(below[1]);
  return false;
}

type MediaListener = (event: { matches: boolean; media: string }) => void;

function installMatchMedia(): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => {
      const listeners = new Set<MediaListener>();
      const list = {
        get matches() {
          return evaluate(query);
        },
        media: query,
        onchange: null,
        addEventListener: (_type: string, listener: MediaListener) => listeners.add(listener),
        removeEventListener: (_type: string, listener: MediaListener) => listeners.delete(listener),
        addListener: (listener: MediaListener) => listeners.add(listener),
        removeListener: (listener: MediaListener) => listeners.delete(listener),
        dispatchEvent: () => false,
      };
      mediaLists.add(() => {
        for (const listener of listeners) listener({ matches: list.matches, media: query });
      });
      return list;
    }),
  );
}

function setWidth(width: number): void {
  viewportWidth = width;
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
}

function resizeTo(width: number): void {
  act(() => {
    setWidth(width);
    for (const notify of mediaLists) notify();
    window.dispatchEvent(new Event("resize"));
  });
}

// ---------------------------------------------------------------------------
// Room helpers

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

let version = 10;
function nextVersion(): number {
  version += 1;
  return version;
}

function trigger(event: string, payload?: unknown): void {
  act(() => {
    mocks.socket.trigger(event, payload);
  });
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
    interviewStartedAt: STARTED_AT,
    interviewEndedAt: null,
    interviewTargetMinutes: null,
    interviewElapsedMs: 60_000,
    ...overrides,
  });
}

/** The timer fields of an interview that has ended. */
const ENDED_FIELDS: Partial<RoomState> = {
  interviewStartedAt: STARTED_AT,
  interviewEndedAt: ENDED_AT,
  interviewElapsedMs: 1_200_000,
};

function joinInterview(role: Role, overrides: Partial<RoomState> = {}): void {
  const partnerRole: Role = role === "interviewer" ? "candidate" : "interviewer";
  version = 10;
  act(() => {
    mocks.socket.trigger("connect");
    mocks.socket.trigger(SocketEvents.USER_JOINED, interviewJoin(1, true, role));
    mocks.socket.trigger(SocketEvents.USER_JOINED, interviewJoin(2, false, partnerRole));
    mocks.socket.trigger(SocketEvents.ROOM_SYNC, interviewSync(3, role, overrides));
    mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, problemLoadedAt(3, "p1"));
  });
}

function joinCollaboration(): void {
  version = 10;
  act(() => {
    mocks.socket.trigger("connect");
    mocks.socket.trigger(SocketEvents.USER_JOINED, joinedAt(1, true));
    mocks.socket.trigger(SocketEvents.USER_JOINED, joinedAt(2, false));
    mocks.socket.trigger(SocketEvents.ROOM_SYNC, syncAt(3, { problemId: "p1" }));
    mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, problemLoadedAt(3, "p1"));
  });
}

function message(overrides: Partial<InterviewerMessage> = {}): InterviewerMessage {
  return {
    id: "m1",
    role: "interviewer",
    text: "Walk me through your approach.",
    timestamp: STARTED_AT,
    authorName: "AI interviewer",
    problemId: "p1",
    ...overrides,
  };
}

/** A versioned interviewer state, as the server sends after a toggle. */
function interviewerState(
  enabled: boolean,
  phase: "awaiting_approach" | "coding" | "wrapped" = "coding",
  transcript: InterviewerMessage[] = [],
): void {
  trigger(SocketEvents.INTERVIEWER_STATE, {
    enabled,
    phase,
    interventionsUsed: 0,
    interventionLimit: 5,
    transcript,
    stateVersion: nextVersion(),
  });
}

/** The server's answer to Turn off: an empty off state, then the room state with the AI off. */
function serverTurnsAiOff(role: Role | "peer"): void {
  interviewerState(false, "coding", []);
  if (role === "peer") {
    trigger(SocketEvents.ROOM_SYNC, syncAt(nextVersion(), { problemId: "p1" }));
  } else {
    trigger(
      SocketEvents.ROOM_SYNC,
      interviewSync(nextVersion(), role, { interviewerEnabled: false }),
    );
  }
}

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

function emitted(event: string) {
  return mocks.socket.emit.mock.calls.filter(([name]) => name === event);
}

/** The chat column of an interview room at 768 px and wider. */
function chatColumn(): HTMLElement {
  return screen.getByTestId("interviewer-column");
}

function startButton(scope: HTMLElement = document.body): HTMLElement {
  return within(scope).getByRole("button", { name: /^start ai interview$/i });
}

function turnOffButton(scope: HTMLElement = document.body): HTMLElement {
  return within(scope).getByRole("button", { name: /^turn off ai interviewer$/i });
}

function queryTurnOffButton(scope: HTMLElement = document.body): HTMLElement | null {
  return within(scope).queryByRole("button", { name: /turn off ai interviewer/i });
}

function confirmDialog(name: string): HTMLElement {
  return screen.getByRole("dialog", { name });
}

function activeElement(): HTMLElement {
  return document.activeElement as HTMLElement;
}

beforeEach(() => {
  sessionStorage.setItem("displayName", "Alice");
  resetMockResizablePanels();
  mediaLists.clear();
  setWidth(DESKTOP_WIDTH);
  installMatchMedia();
});

afterEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  mocks.socket.reset();
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------

describe("AC-M17c and AC-XF2: the AI tab after the interview ends", () => {
  it.each([
    "interviewer",
    "candidate",
  ] as const)("offers the %s no Start button, only the ended text", (role) => {
    renderSolver();
    joinInterview(role, ENDED_FIELDS);

    expect(
      within(chatColumn()).queryByRole("button", { name: /start ai interview/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /start ai interview/i })).not.toBeInTheDocument();
    expect(within(chatColumn()).getByText(ENDED_TEXT)).toBeInTheDocument();
  });

  it.each([
    "interviewer",
    "candidate",
  ] as const)('reads "The interview has ended." for the %s and says nothing about scoring', (role) => {
    renderSolver();
    joinInterview(role, ENDED_FIELDS);

    const column = chatColumn();
    expect(within(column).getByText(ENDED_TEXT)).toBeInTheDocument();
    expect(column.textContent ?? "").not.toMatch(/scor/i);
    expect(column.textContent ?? "").not.toMatch(/only the interviewer/i);
  });

  it("removes Start when the interview ends while the AI is off", () => {
    renderSolver();
    joinInterview("interviewer");
    // While the interview runs, Start is offered and the ended text isn't shown.
    expect(startButton(chatColumn())).toBeEnabled();
    expect(within(chatColumn()).queryByText(ENDED_TEXT)).not.toBeInTheDocument();

    trigger(SocketEvents.ROOM_SYNC, interviewSync(nextVersion(), "interviewer", ENDED_FIELDS));

    expect(
      within(chatColumn()).queryByRole("button", { name: /start ai interview/i }),
    ).not.toBeInTheDocument();
    expect(within(chatColumn()).getByText(ENDED_TEXT)).toBeInTheDocument();
  });

  it("removes Start after the end at phone-tab width too", async () => {
    setWidth(NARROW_WIDTH);
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer", ENDED_FIELDS);

    await user.click(screen.getByTestId("open-interviewer-button"));

    expect(screen.queryByRole("button", { name: /start ai interview/i })).not.toBeInTheDocument();
    expect(screen.getByText(ENDED_TEXT)).toBeInTheDocument();
  });
});

describe("AC-M20a: the Turn off button", () => {
  it("shows the interviewer of an interview room Turn off once the AI is on", () => {
    renderSolver();
    joinInterview("interviewer");
    // The off state has Start, not Turn off.
    expect(queryTurnOffButton()).not.toBeInTheDocument();

    interviewerState(true);

    expect(turnOffButton(screen.getByTestId("interviewer-panel"))).toBeEnabled();
  });

  it("shows a person in a Collaboration room Turn off while the AI is on", () => {
    renderSolver();
    joinCollaboration();
    interviewerState(true);

    expect(turnOffButton(screen.getByTestId("interviewer-panel"))).toBeEnabled();
  });

  it("offers Turn off to the interviewer of an interview room, never the candidate (R-4)", () => {
    const first = renderSolver();
    joinInterview("interviewer");
    interviewerState(true);
    expect(turnOffButton()).toBeInTheDocument();
    first.unmount();
    mocks.socket.reset();

    renderSolver();
    joinInterview("candidate");
    interviewerState(true);

    expect(screen.getByTestId("interviewer-panel")).toBeInTheDocument();
    expect(queryTurnOffButton()).not.toBeInTheDocument();
  });

  it('is disabled while "Compiling..." shows', () => {
    renderSolver();
    joinInterview("interviewer");
    interviewerState(true);

    trigger(SocketEvents.SCORECARD_PENDING);

    expect(turnOffButton()).toBeDisabled();
  });

  it("is disabled while disconnected, and enabled again on reconnect", () => {
    renderSolver();
    joinInterview("interviewer");
    interviewerState(true);

    trigger("disconnect");
    expect(turnOffButton()).toBeDisabled();

    trigger("connect");
    expect(turnOffButton()).toBeEnabled();
  });

  it("stays offered after the AI session wraps up", () => {
    renderSolver();
    joinInterview("interviewer");
    interviewerState(true, "wrapped");

    expect(turnOffButton()).toBeEnabled();
  });
});

describe("AC-M20b: the Turn off confirm", () => {
  it("asks first, with the title, the text and the Turn off button (R-7)", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");
    interviewerState(true);

    await user.click(turnOffButton());

    const dialog = confirmDialog(TURN_OFF_TITLE);
    expect(dialog).toHaveAttribute("data-testid", "confirm-dialog");
    expect(dialog).toHaveTextContent(TURN_OFF_TEXT);
    expect(within(dialog).getByRole("button", { name: "Turn off" })).toBeInTheDocument();
    expect(emitted(SocketEvents.INTERVIEWER_TOGGLE)).toHaveLength(0);
  });

  it("sends nothing on Cancel", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");
    interviewerState(true);

    await user.click(turnOffButton());
    await user.click(
      within(confirmDialog(TURN_OFF_TITLE)).getByRole("button", { name: /cancel/i }),
    );

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(emitted(SocketEvents.INTERVIEWER_TOGGLE)).toHaveLength(0);
  });

  it("sends nothing on Escape", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");
    interviewerState(true);

    await user.click(turnOffButton());
    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(emitted(SocketEvents.INTERVIEWER_TOGGLE)).toHaveLength(0);
  });

  it("sends interviewer:toggle with enabled false once on Turn off", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");
    interviewerState(true);

    await user.click(turnOffButton());
    await user.click(
      within(confirmDialog(TURN_OFF_TITLE)).getByRole("button", { name: "Turn off" }),
    );

    const toggles = emitted(SocketEvents.INTERVIEWER_TOGGLE);
    expect(toggles).toHaveLength(1);
    expect(toggles[0]?.[1]).toEqual({ enabled: false });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("sends it once in a Collaboration room too", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinCollaboration();
    interviewerState(true);

    await user.click(turnOffButton());
    await user.click(
      within(confirmDialog(TURN_OFF_TITLE)).getByRole("button", { name: "Turn off" }),
    );

    const toggles = emitted(SocketEvents.INTERVIEWER_TOGGLE);
    expect(toggles).toHaveLength(1);
    expect(toggles[0]?.[1]).toEqual({ enabled: false });
  });

  it.each([
    [DESKTOP_WIDTH, NARROW_WIDTH],
    [NARROW_WIDTH, DESKTOP_WIDTH],
  ])("stays open when the window goes from %i px to %i px", async (from, to) => {
    setWidth(from);
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");
    interviewerState(true);
    if (from < 768) await user.click(screen.getByTestId("open-interviewer-button"));

    await user.click(turnOffButton());
    resizeTo(to);

    const dialog = confirmDialog(TURN_OFF_TITLE);
    await user.click(within(dialog).getByRole("button", { name: "Turn off" }));
    expect(emitted(SocketEvents.INTERVIEWER_TOGGLE)).toHaveLength(1);
    serverTurnsAiOff("interviewer");
    expect(startButton()).toHaveFocus();
  });

  it("closes by itself when the AI goes off, and doesn't come back", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");
    interviewerState(true);

    await user.click(turnOffButton());
    interviewerState(false);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    interviewerState(true);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(emitted(SocketEvents.INTERVIEWER_TOGGLE)).toHaveLength(0);
  });

  it("closes by itself when a scorecard starts compiling", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");
    interviewerState(true);

    await user.click(turnOffButton());
    trigger(SocketEvents.SCORECARD_PENDING);

    expect(screen.queryByRole("dialog", { name: TURN_OFF_TITLE })).not.toBeInTheDocument();
    expect(emitted(SocketEvents.INTERVIEWER_TOGGLE)).toHaveLength(0);
  });

  it("closes by itself when the connection drops, and stays closed on reconnect", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");
    interviewerState(true);

    await user.click(turnOffButton());
    trigger("disconnect");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    trigger("connect");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(emitted(SocketEvents.INTERVIEWER_TOGGLE)).toHaveLength(0);
  });

  it.each([
    "interviewer",
    "candidate",
  ] as const)('shows the %s the off state with an empty chat and no "View scorecard", also after the AI comes on again', async (role) => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview(role);
    interviewerState(true, "wrapped", [message()]);
    trigger(SocketEvents.SCORECARD_READY, scorecard());
    // The scorecard dialog opens on arrival; close it so "View scorecard" is the way back.
    await user.keyboard("{Escape}");
    expect(screen.getByText("Walk me through your approach.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /view scorecard/i })).toBeInTheDocument();

    serverTurnsAiOff(role);

    expect(screen.queryByTestId("interviewer-panel")).not.toBeInTheDocument();
    expect(screen.queryByText("Walk me through your approach.")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /view scorecard/i })).not.toBeInTheDocument();

    interviewerState(true, "coding");

    expect(screen.getByTestId("interviewer-panel")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /view scorecard/i })).not.toBeInTheDocument();
  });

  it("closes a scorecard dialog that is open when the AI goes off", () => {
    renderSolver();
    joinInterview("candidate");
    interviewerState(true, "wrapped");
    trigger(SocketEvents.SCORECARD_READY, scorecard());
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    serverTurnsAiOff("candidate");

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("doesn't bring the old scorecard back when the AI comes on again", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");
    interviewerState(true, "wrapped");
    trigger(SocketEvents.SCORECARD_READY, scorecard());
    await user.keyboard("{Escape}");

    serverTurnsAiOff("interviewer");
    interviewerState(true, "coding");

    expect(screen.getByTestId("interviewer-panel")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /view scorecard/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("clears the scorecard in a Collaboration room too", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinCollaboration();
    interviewerState(true, "wrapped");
    trigger(SocketEvents.SCORECARD_READY, scorecard());
    await user.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: /view scorecard/i })).toBeInTheDocument();

    serverTurnsAiOff("peer");
    expect(screen.queryByRole("button", { name: /view scorecard/i })).not.toBeInTheDocument();

    interviewerState(true, "coding");
    expect(screen.getByTestId("interviewer-panel")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /view scorecard/i })).not.toBeInTheDocument();
  });
});

describe("AC-M20c: the Start confirm", () => {
  it("asks first in an interview room, with its title, text and Start button (R-7)", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");

    await user.click(startButton(chatColumn()));

    const dialog = confirmDialog(START_TITLE);
    expect(dialog).toHaveAttribute("data-testid", "confirm-dialog");
    expect(dialog).toHaveTextContent(START_TEXT_INTERVIEW);
    expect(within(dialog).getByRole("button", { name: "Start" })).toBeInTheDocument();
    expect(emitted(SocketEvents.INTERVIEWER_TOGGLE)).toHaveLength(0);
  });

  it("uses the Collaboration text in a Collaboration room", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinCollaboration();

    await user.click(screen.getByRole("tab", { name: /^AI interviewer/ }));
    await user.click(startButton());

    const dialog = confirmDialog(START_TITLE);
    expect(dialog).toHaveTextContent(START_TEXT_COLLABORATION);
    expect(dialog).not.toHaveTextContent(START_TEXT_INTERVIEW);
    expect(emitted(SocketEvents.INTERVIEWER_TOGGLE)).toHaveLength(0);
  });

  it("sends interviewer:toggle with enabled true once on Start", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");

    await user.click(startButton(chatColumn()));
    await user.click(within(confirmDialog(START_TITLE)).getByRole("button", { name: "Start" }));

    const toggles = emitted(SocketEvents.INTERVIEWER_TOGGLE);
    expect(toggles).toHaveLength(1);
    expect(toggles[0]?.[1]).toEqual({ enabled: true });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("sends nothing on Cancel", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");

    await user.click(startButton(chatColumn()));
    await user.click(within(confirmDialog(START_TITLE)).getByRole("button", { name: /cancel/i }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(emitted(SocketEvents.INTERVIEWER_TOGGLE)).toHaveLength(0);
  });

  it.each([
    [DESKTOP_WIDTH, NARROW_WIDTH],
    [NARROW_WIDTH, DESKTOP_WIDTH],
  ])("stays open when the window goes from %i px to %i px", async (from, to) => {
    setWidth(from);
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");
    if (from < 768) await user.click(screen.getByTestId("open-interviewer-button"));

    await user.click(startButton());
    resizeTo(to);

    const dialog = confirmDialog(START_TITLE);
    await user.click(within(dialog).getByRole("button", { name: "Start" }));
    const toggles = emitted(SocketEvents.INTERVIEWER_TOGGLE);
    expect(toggles).toHaveLength(1);
    expect(toggles[0]?.[1]).toEqual({ enabled: true });
    interviewerState(true);
    expect(screen.getByText("Coding")).toHaveFocus();
  });

  it("closes by itself when the AI comes on, and doesn't come back", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");

    await user.click(startButton(chatColumn()));
    interviewerState(true);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    interviewerState(false);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(emitted(SocketEvents.INTERVIEWER_TOGGLE)).toHaveLength(0);
  });

  it("closes by itself when the interview ends", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");

    await user.click(startButton(chatColumn()));
    trigger(SocketEvents.ROOM_SYNC, interviewSync(nextVersion(), "interviewer", ENDED_FIELDS));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(emitted(SocketEvents.INTERVIEWER_TOGGLE)).toHaveLength(0);
  });

  it("closes by itself when the connection drops, and stays closed on reconnect", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");

    await user.click(startButton(chatColumn()));
    trigger("disconnect");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    trigger("connect");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(emitted(SocketEvents.INTERVIEWER_TOGGLE)).toHaveLength(0);
  });
});

describe("AC-M20d: focus after the Start and Turn off confirms (R-24)", () => {
  it("moves focus to the phase label when the AI comes on after a confirmed Start", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");

    await user.click(startButton(chatColumn()));
    await user.click(within(confirmDialog(START_TITLE)).getByRole("button", { name: "Start" }));
    interviewerState(true, "coding");

    const focused = activeElement();
    expect(focused).not.toBe(document.body);
    expect(screen.getByTestId("interviewer-panel")).toContainElement(focused);
    expect(focused.textContent?.trim()).toBe("Coding");
  });

  it("moves focus to the phase label in a Collaboration room too", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinCollaboration();

    await user.click(screen.getByRole("tab", { name: /^AI interviewer/ }));
    await user.click(startButton());
    await user.click(within(confirmDialog(START_TITLE)).getByRole("button", { name: "Start" }));
    interviewerState(true, "awaiting_approach");

    const focused = activeElement();
    expect(focused).not.toBe(document.body);
    expect(focused.textContent?.trim()).toBe("Discussing approach");
  });

  it('moves focus to "Start AI interview" when the AI goes off after a confirmed Turn off', async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");
    interviewerState(true);

    await user.click(turnOffButton());
    await user.click(
      within(confirmDialog(TURN_OFF_TITLE)).getByRole("button", { name: "Turn off" }),
    );
    serverTurnsAiOff("interviewer");

    const focused = activeElement();
    expect(focused).not.toBe(document.body);
    expect(focused).toBe(startButton(chatColumn()));
  });

  it("moves focus to the AI tab's text when Start isn't offered after a Turn off", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer", {
      ...ENDED_FIELDS,
      interviewerEnabled: true,
      isInterviewerSessionEnded: true,
    });
    interviewerState(true, "wrapped");

    await user.click(turnOffButton());
    await user.click(
      within(confirmDialog(TURN_OFF_TITLE)).getByRole("button", { name: "Turn off" }),
    );
    interviewerState(false, "wrapped", []);
    trigger(
      SocketEvents.ROOM_SYNC,
      interviewSync(nextVersion(), "interviewer", { ...ENDED_FIELDS, interviewerEnabled: false }),
    );

    const focused = activeElement();
    expect(focused).not.toBe(document.body);
    expect(chatColumn()).toContainElement(focused);
    expect(focused.textContent).toContain(ENDED_TEXT);
  });
});

describe("AC-L54: the compiling text follows the role", () => {
  function spinnerIn(element: HTMLElement): Element | undefined {
    return [element, ...Array.from(element.querySelectorAll("*"))].find((node) =>
      node.classList.contains("animate-spin"),
    );
  }

  it('tells the interviewer "Compiling the candidate\'s scorecard..." and the candidate "Compiling your scorecard...", both with the spinner', () => {
    const first = renderSolver();
    joinInterview("candidate");
    interviewerState(true);
    trigger(SocketEvents.SCORECARD_PENDING);

    const candidateStatus = screen.getByTestId("interviewer-scorecard-status");
    expect(candidateStatus).toHaveTextContent("Compiling your scorecard...");
    expect(candidateStatus).not.toHaveTextContent(/candidate's/);
    expect(spinnerIn(candidateStatus)).toBeDefined();
    first.unmount();
    mocks.socket.reset();

    renderSolver();
    joinInterview("interviewer");
    interviewerState(true);
    trigger(SocketEvents.SCORECARD_PENDING);

    const status = screen.getByTestId("interviewer-scorecard-status");
    expect(status).toHaveTextContent("Compiling the candidate's scorecard...");
    expect(status).not.toHaveTextContent("Compiling your scorecard...");
    expect(spinnerIn(status)).toBeDefined();
  });
});

describe("AC-XF3: focus after the AI panel's End wraps up (R-24)", () => {
  it('moves focus to the phase label "Interview complete", not the body', async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");
    interviewerState(true);

    await user.click(
      within(screen.getByTestId("interviewer-panel")).getByRole("button", {
        name: /^end interview$/i,
      }),
    );
    await user.click(
      within(confirmDialog("End the interview and create the scorecard?")).getByRole("button", {
        name: "End interview",
      }),
    );
    expect(emitted(SocketEvents.INTERVIEWER_END)).toHaveLength(1);
    trigger(SocketEvents.SCORECARD_PENDING);
    interviewerState(true, "wrapped");

    const focused = activeElement();
    expect(focused).not.toBe(document.body);
    expect(screen.getByTestId("interviewer-panel")).toContainElement(focused);
    expect(focused.textContent?.trim()).toBe("Interview complete");
  });
});

describe('AC-XF4: errors in the AI panel have role="alert" (R-8)', () => {
  const ERROR = "The AI interviewer isn't available right now.";

  function expectAlert(scope: HTMLElement): void {
    const text = within(scope).getByText(ERROR);
    const alert = text.closest('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(scope).toContainElement(alert as HTMLElement);
  }

  it("marks an error in the off state as an alert", () => {
    renderSolver();
    joinInterview("interviewer");

    trigger(SocketEvents.INTERVIEWER_ERROR, { message: ERROR });

    expectAlert(chatColumn());
  });

  it("marks an error in the on state as an alert", () => {
    renderSolver();
    joinInterview("candidate");
    interviewerState(true);

    trigger(SocketEvents.INTERVIEWER_ERROR, { message: ERROR });

    expectAlert(screen.getByTestId("interviewer-panel"));
  });
});

describe("AC-NF4: the AI panel's End confirm closes when the AI turns off", () => {
  it("closes by itself, sends nothing, and doesn't reopen when the AI comes on again", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");
    interviewerState(true);

    await user.click(
      within(screen.getByTestId("interviewer-panel")).getByRole("button", {
        name: /^end interview$/i,
      }),
    );
    expect(confirmDialog("End the interview and create the scorecard?")).toBeInTheDocument();

    interviewerState(false);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    interviewerState(true);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(emitted(SocketEvents.INTERVIEWER_END)).toHaveLength(0);
  });
});

it("does not steal focus when a blurred panel button stays mounted", () => {
  renderSolver();
  joinInterview("interviewer");
  interviewerState(true, "awaiting_approach");
  const button = turnOffButton();
  button.focus();
  button.blur();
  interviewerState(true, "coding");
  expect(screen.getByText("Coding")).not.toHaveFocus();
});

it("does not switch tabs on a join carrying an existing AI session", () => {
  setWidth(NARROW_WIDTH);
  renderSolver();
  joinInterview("interviewer", { interviewerEnabled: true });
  expect(screen.getByTestId("results-tab-interviewer")).toHaveAttribute("aria-selected", "false");
});
