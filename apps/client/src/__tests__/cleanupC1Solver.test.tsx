import {
  ExecutionErrorType,
  type RoomState,
  RUNNER_UNAVAILABLE_MESSAGE,
  SocketEvents,
  type UserJoinedPayload,
} from "@codeshare/shared";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockSocket } from "./utils/mock-socket.ts";
import { mockPanelsState, resetMockResizablePanels } from "./utils/mockResizablePanels.tsx";
import { joinedAt, problemLoadedAt, syncAt } from "./utils/roomOrderFixtures.ts";

// Cleanup group c1 (docs/longrun/ux-fixes/cleanup/c1.md), at the Solver page:
// entries 1-3 (Retry and opening Results), 4 and 14 (page shortcut guards), 6-9 (both
// confirms live in SolverPage, keep the chat draft, and keep their buttons' guards),
// 10 (AI on doesn't move off Test cases), 11 (Import doesn't reopen), 15 (scorecard
// status region) and 16 (resize handle names).

const mocks = vi.hoisted(() => ({
  socket: null as unknown as ReturnType<typeof import("./utils/mock-socket.ts").createMockSocket>,
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  collapsed: {} as Record<string, boolean>,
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
// The shared panel mock records each panel's collapsed flag in mockPanelsState.
vi.mock("react-resizable-panels", () => import("./utils/mockResizablePanels.tsx"));

import { InterviewerPanel } from "../components/InterviewerPanel.tsx";
import { SolverPage } from "../pages/SolverPage.tsx";
import { NoticeProvider } from "../providers/NoticeProvider.tsx";
import { RoomProvider } from "../providers/RoomProvider.tsx";

mocks.socket = createMockSocket();

type Role = "interviewer" | "candidate";

const PHONE_WIDTH = 375;
const NARROW_WIDTH = 700;
const DESKTOP_WIDTH = 1024;

// ---------------------------------------------------------------------------
// matchMedia against a simulated width, with change events.

let viewportWidth = DESKTOP_WIDTH;
const mediaLists = new Set<() => void>();

function evaluate(query: string): boolean {
  // "not all and (...)" is the exact opposite of the condition after it.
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

function joinCollaboration(): void {
  act(() => {
    mocks.socket.trigger("connect");
    mocks.socket.trigger(SocketEvents.USER_JOINED, joinedAt(1, true));
    mocks.socket.trigger(SocketEvents.USER_JOINED, joinedAt(2, false));
    mocks.socket.trigger(SocketEvents.ROOM_SYNC, syncAt(3, { problemId: "p1" }));
    mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, problemLoadedAt(3, "p1"));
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

function interviewSync(stateVersion: number, ownRole: Role): RoomState {
  const partnerRole: Role = ownRole === "interviewer" ? "candidate" : "interviewer";
  return syncAt(stateVersion, {
    mode: "interview",
    problemId: "p1",
    users: [
      { id: "user-1", displayName: "Alice", role: ownRole, connected: true },
      { id: "user-2", displayName: "Bob", role: partnerRole, connected: true },
    ],
  });
}

function joinInterview(role: Role): void {
  const partnerRole: Role = role === "interviewer" ? "candidate" : "interviewer";
  const loaded = problemLoadedAt(3, "p1");
  act(() => {
    mocks.socket.trigger("connect");
    mocks.socket.trigger(SocketEvents.USER_JOINED, interviewJoin(1, true, role));
    mocks.socket.trigger(SocketEvents.USER_JOINED, interviewJoin(2, false, partnerRole));
    mocks.socket.trigger(SocketEvents.ROOM_SYNC, interviewSync(3, role));
    mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, {
      ...loaded,
      problem: { ...loaded.problem, hasSolution: true },
    });
  });
}

function startAiInterviewer(): void {
  trigger(SocketEvents.INTERVIEWER_STATE, {
    enabled: true,
    phase: "coding",
    interventionsUsed: 0,
    interventionLimit: 5,
    transcript: [],
    stateVersion: 4,
  });
}

function startExecution(executionType: "run" | "submit", startedBy = "Bob"): void {
  trigger(SocketEvents.EXECUTION_STARTED, {
    executionType,
    startedBy,
    executionStaleInMs: 30_000,
    stateVersion: nextVersion(),
  });
}

function runnerUnavailable(): void {
  trigger(SocketEvents.EXECUTION_ERROR, {
    errorType: ExecutionErrorType.RUNNER_UNAVAILABLE,
    message: RUNNER_UNAVAILABLE_MESSAGE,
    stateVersion: nextVersion(),
  });
}

function finishRun(): void {
  trigger(SocketEvents.EXECUTION_RESULT, {
    type: "run",
    passed: 1,
    total: 1,
    results: [],
    stateVersion: nextVersion(),
  });
}

function emitted(event: string) {
  return mocks.socket.emit.mock.calls.filter(([name]) => name === event);
}

function confirmButtonIn(dialog: HTMLElement): HTMLElement {
  const buttons = within(dialog)
    .getAllByRole("button")
    .filter((button) => !/cancel|close|dismiss/i.test(button.textContent ?? ""))
    .filter((button) => !/cancel|close|dismiss/i.test(button.getAttribute("aria-label") ?? ""));
  expect(buttons).toHaveLength(1);
  return buttons[0] as HTMLElement;
}

/** Tests run without CSS, so hidden means `hidden`, `aria-hidden` or the `hidden` class. */
function isShown(element: HTMLElement): boolean {
  let node: HTMLElement | null = element;
  while (node) {
    if (node.hidden || node.getAttribute("aria-hidden") === "true") return false;
    if (node.classList.contains("hidden")) return false;
    node = node.parentElement;
  }
  return true;
}

function resultsToggle(): HTMLElement {
  return screen.getByTestId("toggle-results-panel");
}

beforeEach(() => {
  sessionStorage.setItem("displayName", "Alice");
  resetMockResizablePanels();
  mocks.collapsed = mockPanelsState.collapsed;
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

describe("entry 1: Retry repeats the failed action", () => {
  it("submits again after this person's Submit failed with a runner error", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinCollaboration();

    await user.click(screen.getByTestId("submit-code-button"));
    startExecution("submit", "Alice");
    runnerUnavailable();
    await user.click(screen.getByRole("button", { name: /retry/i }));

    expect(emitted(SocketEvents.CODE_SUBMIT)).toHaveLength(2);
    expect(emitted(SocketEvents.CODE_RUN)).toHaveLength(0);
  });

  it("submits again after the partner's Submit failed with a runner error", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinCollaboration();

    startExecution("submit", "Bob");
    runnerUnavailable();
    await user.click(screen.getByRole("button", { name: /retry/i }));

    expect(emitted(SocketEvents.CODE_SUBMIT)).toHaveLength(1);
    expect(emitted(SocketEvents.CODE_RUN)).toHaveLength(0);
  });

  it("runs again after a failed Run", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinCollaboration();

    startExecution("run", "Bob");
    runnerUnavailable();
    await user.click(screen.getByRole("button", { name: /retry/i }));

    expect(emitted(SocketEvents.CODE_RUN)).toHaveLength(1);
    expect(emitted(SocketEvents.CODE_SUBMIT)).toHaveLength(0);
  });
});

describe("entry 2: a runner error opens a collapsed Results panel", () => {
  it("expands Results and shows the runner error", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinCollaboration();

    await user.click(resultsToggle());
    expect(resultsToggle()).toHaveAccessibleName("Show results panel");

    runnerUnavailable();

    expect(resultsToggle()).toHaveAccessibleName("Hide results panel");
    expect(mocks.collapsed.results).toBe(false);
    expect(screen.getByText(RUNNER_UNAVAILABLE_MESSAGE)).toBeInTheDocument();
  });
});

describe("entry 3: a partner's run keeps the AI chat column visible", () => {
  it("expands a collapsed Results panel in an interview room at 1024px", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("candidate");
    startAiInterviewer();

    await user.click(resultsToggle());
    expect(resultsToggle()).toHaveAccessibleName("Show results panel");

    startExecution("run", "Bob");

    expect(resultsToggle()).toHaveAccessibleName("Hide results panel");
    expect(mocks.collapsed.results).toBe(false);
    expect(screen.getByTestId("interviewer-column")).toBeInTheDocument();
  });

  it("leaves a collapsed Results panel alone in a Collaboration room", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinCollaboration();

    await user.click(resultsToggle());
    startExecution("run", "Bob");

    expect(resultsToggle()).toHaveAccessibleName("Show results panel");
  });
});

describe("entry 4: Cmd/Ctrl+Enter in the AI chat input", () => {
  function chatInput(): HTMLElement {
    return screen.getByTestId("interviewer-input");
  }

  it("runs the code once and sends no message on Ctrl+Enter", () => {
    renderSolver();
    joinInterview("candidate");
    startAiInterviewer();

    fireEvent.change(chatInput(), { target: { value: "hash map" } });
    fireEvent.keyDown(chatInput(), { key: "Enter", ctrlKey: true });

    expect(emitted(SocketEvents.CODE_RUN)).toHaveLength(1);
    expect(emitted(SocketEvents.INTERVIEWER_USER_MESSAGE)).toHaveLength(0);
  });

  it("sends 1 message and runs nothing on plain Enter", () => {
    renderSolver();
    joinInterview("candidate");
    startAiInterviewer();

    fireEvent.change(chatInput(), { target: { value: "hash map" } });
    fireEvent.keyDown(chatInput(), { key: "Enter" });

    expect(emitted(SocketEvents.INTERVIEWER_USER_MESSAGE)).toHaveLength(1);
    expect(emitted(SocketEvents.CODE_RUN)).toHaveLength(0);
  });

  it("sends nothing on Shift+Enter or while composing", () => {
    renderSolver();
    joinInterview("candidate");
    startAiInterviewer();

    fireEvent.change(chatInput(), { target: { value: "hash map" } });
    fireEvent.keyDown(chatInput(), { key: "Enter", shiftKey: true });
    fireEvent.keyDown(chatInput(), { key: "Enter", isComposing: true });

    expect(emitted(SocketEvents.INTERVIEWER_USER_MESSAGE)).toHaveLength(0);
  });
});

describe("entry 14: the shortcut while a dialog is open", () => {
  it("runs nothing with a confirm open and focus on the body", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");

    await user.click(screen.getByTestId("reveal-solution-button"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    act(() => {
      (document.activeElement as HTMLElement | null)?.blur();
    });
    fireEvent.keyDown(document.body, { key: "Enter", ctrlKey: true });

    expect(emitted(SocketEvents.CODE_RUN)).toHaveLength(0);
  });
});

describe("entry 6: the End interview confirm survives a tab change", () => {
  it("stays open at phone width when a run brings Results forward", async () => {
    setWidth(PHONE_WIDTH);
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");
    startAiInterviewer();

    await user.click(screen.getByTestId("open-interviewer-button"));
    await user.click(screen.getByTestId("interviewer-end-button"));
    startExecution("run", "Bob");

    expect(screen.queryByTestId("interviewer-end-button")).not.toBeInTheDocument();
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("End the interview and create the scorecard?");
    expect(isShown(dialog)).toBe(true);

    await user.click(confirmButtonIn(dialog));
    expect(emitted(SocketEvents.INTERVIEWER_END)).toHaveLength(1);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("entry 7: the chat draft survives crossing 768px", () => {
  it("keeps the typed draft after the chat moves from its column to the AI tab", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("candidate");
    startAiInterviewer();

    await user.type(screen.getByTestId("interviewer-input"), "two pointers");
    resizeTo(NARROW_WIDTH);
    await user.click(screen.getByTestId("open-interviewer-button"));

    expect(screen.getByTestId("interviewer-input")).toHaveValue("two pointers");
  });
});

describe("entry 8: the Show solution confirm at phone width", () => {
  it("stays visible when Results comes forward, and confirm still sends", async () => {
    setWidth(PHONE_WIDTH);
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");

    await user.click(screen.getByRole("tab", { name: "Code" }));
    await user.click(screen.getByTestId("reveal-solution-button"));
    // A runner error brings Results forward and hides the Code panel that holds the toolbar,
    // without starting a run (entry 9 closes the dialog on a run).
    runnerUnavailable();

    expect(isShown(screen.getByTestId("reveal-solution-button"))).toBe(false);
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("Show the solution to the candidate?");
    expect(isShown(dialog)).toBe(true);

    await user.click(confirmButtonIn(dialog));
    expect(emitted(SocketEvents.SOLUTION_REVEAL)).toHaveLength(1);
  });
});

describe("entry 9: a confirm closes when its control is disabled", () => {
  it("closes Show solution when a run starts and doesn't reopen after it", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");

    await user.click(screen.getByTestId("reveal-solution-button"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    startExecution("run", "Bob");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    finishRun();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(emitted(SocketEvents.SOLUTION_REVEAL)).toHaveLength(0);
  });

  it("closes End interview on a disconnect and doesn't reopen on reconnect", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");
    startAiInterviewer();

    await user.click(screen.getByTestId("interviewer-end-button"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    trigger("disconnect");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    trigger("connect");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(emitted(SocketEvents.INTERVIEWER_END)).toHaveLength(0);
  });

  it("closes End interview when the scorecard starts compiling", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("interviewer");
    startAiInterviewer();

    await user.click(screen.getByTestId("interviewer-end-button"));
    trigger(SocketEvents.SCORECARD_PENDING);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("entry 10: the AI coming on at desktop width", () => {
  it("keeps Test cases selected in an interview room at 1024px", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterview("candidate");

    await user.click(screen.getByRole("tab", { name: "Test cases" }));
    startAiInterviewer();

    expect(screen.getByRole("tab", { name: "Test cases" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("still brings the AI tab forward below 768px", () => {
    setWidth(NARROW_WIDTH);
    renderSolver();
    joinInterview("candidate");

    startAiInterviewer();

    // The Results panel is behind the phone tabs, so its tabs are hidden here.
    expect(screen.getByRole("tab", { name: /^AI interviewer/, hidden: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });
});

describe("entry 11: the Import dialog doesn't reopen by itself (Solver)", () => {
  it("stays closed after the flag goes off and comes back", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinCollaboration();

    await user.click(screen.getByTestId("solver-import-button"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    trigger(SocketEvents.USER_JOINED, { ...joinedAt(nextVersion(), true), isImportEnabled: false });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    trigger(SocketEvents.USER_JOINED, { ...joinedAt(nextVersion(), true), isImportEnabled: true });
    expect(screen.getByTestId("solver-import-button")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("entry 15: the scorecard status region", () => {
  const props = {
    enabled: true,
    phase: "coding" as const,
    transcript: [],
    error: null,
    connected: true,
    canToggle: true,
    onToggle: vi.fn(),
    onSendMessage: vi.fn(),
    onRequestEnd: vi.fn(),
    onSeen: vi.fn(),
  };

  it("is mounted and empty before the scorecard is pending, then holds the text", () => {
    const { rerender } = render(<InterviewerPanel {...props} scorecardPending={false} />);
    const status = screen.getByTestId("interviewer-scorecard-status");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toBeEmptyDOMElement();

    rerender(<InterviewerPanel {...props} scorecardPending={true} />);

    expect(screen.getByTestId("interviewer-scorecard-status")).toBe(status);
    expect(status).toHaveTextContent("Compiling your scorecard...");
  });
});

describe("entry 16: the resize handles have names", () => {
  it("names both separators at desktop width", () => {
    renderSolver();
    joinCollaboration();

    expect(screen.getByRole("separator", { name: "Resize problem panel" })).toBeInTheDocument();
    expect(screen.getByRole("separator", { name: "Resize results panel" })).toBeInTheDocument();
  });
});

describe("Solver headings and keyboard navigation", () => {
  it.each([
    true,
    false,
  ])("keeps a single problem h1 on each tab with optional sections: %s", async (withSections) => {
    const user = userEvent.setup();
    renderSolver();
    joinCollaboration();
    const loaded = problemLoadedAt(nextVersion(), "p1");
    trigger(SocketEvents.PROBLEM_LOADED, {
      ...loaded,
      problem: { ...loaded.problem, constraints: withSections ? ["n > 0"] : [] },
      visibleTestCases: withSections ? loaded.visibleTestCases : [],
    });
    if (withSections) {
      trigger(SocketEvents.TESTCASE_ADDED, {
        testCase: { input: { n: 2 }, expectedOutput: 2 },
        stateVersion: nextVersion(),
      });
    }
    trigger(SocketEvents.EXECUTION_RESULT, {
      type: "run",
      passed: 1,
      total: 1,
      cases: [],
      userStdout: "Hello",
      stateVersion: nextVersion(),
    });

    for (const tab of ["testcases", "results", "interviewer"]) {
      await user.click(screen.getByTestId(`results-tab-${tab}`));
      const headings = screen.getAllByRole("heading");
      expect(headings[0]?.tagName).toBe("H1");
      expect(headings[0]).toHaveTextContent("Problem p1");
      for (const heading of headings.slice(1)) expect(heading.tagName).toBe("H2");
      if (tab === "results")
        expect(screen.getByRole("heading", { name: /console output/i })).toBeVisible();
      if (tab === "testcases") {
        expect(screen.getByRole("heading", { name: /add test case/i })).toBeVisible();
        expect(Boolean(screen.queryByRole("heading", { name: /constraints/i }))).toBe(withSections);
        expect(Boolean(screen.queryByRole("heading", { name: /^test cases$/i }))).toBe(
          withSections,
        );
        expect(Boolean(screen.queryByRole("heading", { name: /^custom test cases$/i }))).toBe(
          withSections,
        );
      }
    }
  });

  it.each([
    PHONE_WIDTH,
    DESKTOP_WIDTH,
  ])("links each tab and moves focus and selection with Home and End at %i", async (width) => {
    const user = userEvent.setup();
    setWidth(width);
    renderSolver();
    joinInterview("interviewer");
    for (const name of width === PHONE_WIDTH
      ? ["Solver panels", "Results panel"]
      : ["Results panel"]) {
      const tabs = within(screen.getByRole("tablist", { name })).getAllByRole("tab");
      const first = tabs[0];
      const last = tabs.at(-1);
      if (!first || !last) throw new Error("Missing tabs");
      first.focus();
      for (const [key, selected] of [
        ["End", last],
        ["Home", first],
        ["End", last],
      ] as const) {
        await user.keyboard(`{${key}}`);
        expect(selected).toHaveFocus();
        for (const tab of tabs) {
          expect(tab).toHaveAttribute("aria-selected", String(tab === selected));
          const panel = document.getElementById(tab.getAttribute("aria-controls") ?? "");
          expect(tab.id).not.toBe("");
          expect(panel).toHaveAttribute("role", "tabpanel");
          expect(panel).toHaveAttribute("aria-labelledby", tab.id);
          expect(panel?.hidden).toBe(tab !== selected);
        }
      }
    }
  });

  it("keeps keyboard focus through a failed retry and respects subsequent focus changes", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinCollaboration();
    runnerUnavailable();
    const retry = screen.getByRole("button", { name: "Retry" });
    retry.focus();
    await user.keyboard("{Enter}");
    startExecution("run", "Alice");
    expect(screen.getByRole("tabpanel", { name: "Results" })).toHaveFocus();
    runnerUnavailable();
    const next = screen.getByRole("button", { name: "Retry" });
    expect(next).toHaveFocus();
    await user.keyboard("{Enter}");
    startExecution("run", "Alice");
    const tab = screen.getByTestId("results-tab-results");
    tab.focus();
    runnerUnavailable();
    expect(tab).toHaveFocus();
  });
});
