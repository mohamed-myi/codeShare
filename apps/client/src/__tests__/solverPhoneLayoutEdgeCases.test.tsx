import type { InterviewerMessage } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockSocket } from "./utils/mock-socket.ts";
import { joinedAt, problemLoadedAt, syncAt } from "./utils/roomOrderFixtures.ts";

// Edge cases for t25-solver-phone beyond the acceptance tests: keyboard use of the panel
// tabs, the tab/panel wiring, what the phone toolbar leaves out, and the AI chat shortcut
// in the bottom bar.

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

import { SolverToolbar } from "../components/SolverToolbar.tsx";
import { SolverPage } from "../pages/SolverPage.tsx";
import { NoticeProvider } from "../providers/NoticeProvider.tsx";
import { RoomProvider } from "../providers/RoomProvider.tsx";

mocks.socket = createMockSocket();

let viewportWidth = 1280;

function installMatchMedia(): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => {
      // "not all and (...)" is the exact opposite of the condition after it.
      const negated = /^\s*not all and\s+/.test(query);
      const below = /\(width < ([\d.]+)px\)/.exec(query);
      const max = /\(max-width: ([\d.]+)px\)/.exec(query);
      const min = /\(min-width: ([\d.]+)px\)/.exec(query);
      const evaluate = () => {
        if (below) return viewportWidth < Number(below[1]);
        if (max) return viewportWidth <= Number(max[1]);
        if (min) return viewportWidth >= Number(min[1]);
        return false;
      };
      return {
        get matches() {
          return negated ? !evaluate() : evaluate();
        },
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: () => false,
      };
    }),
  );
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

function joinRoom(): void {
  act(() => {
    mocks.socket.trigger("connect");
    mocks.socket.trigger(SocketEvents.USER_JOINED, joinedAt(1, true));
    mocks.socket.trigger(SocketEvents.USER_JOINED, joinedAt(2, false));
    mocks.socket.trigger(
      SocketEvents.ROOM_SYNC,
      syncAt(3, {
        users: [
          { id: "user-1", displayName: "Alice", role: "peer", connected: true },
          { id: "user-2", displayName: "Bob", role: "peer", connected: true },
        ],
        problemId: "p1",
      }),
    );
    mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, problemLoadedAt(3, "p1"));
  });
}

function panelTablist(): HTMLElement {
  return screen.getByRole("tablist", { name: "Solver panels" });
}

function panelTab(name: string): HTMLElement {
  return within(panelTablist()).getByRole("tab", { name });
}

function chatMessage(id: string, text: string): InterviewerMessage {
  return {
    id,
    role: "interviewer",
    text,
    timestamp: "2026-12-01T10:00:00.000Z",
    authorName: "AI interviewer",
    problemId: "p1",
  };
}

beforeEach(() => {
  sessionStorage.setItem("displayName", "Alice");
  localStorage.clear();
  viewportWidth = 375;
  installMatchMedia();
});

afterEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  mocks.socket.reset();
  vi.unstubAllGlobals();
});

describe("phone panel tabs", () => {
  it("moves between the panel tabs with the arrow keys, wrapping at both ends", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinRoom();

    panelTab("Problem").focus();
    await user.keyboard("{ArrowLeft}");
    expect(panelTab("Results")).toHaveFocus();
    expect(panelTab("Results")).toHaveAttribute("aria-selected", "true");

    await user.keyboard("{ArrowRight}");
    expect(panelTab("Problem")).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(panelTab("Code")).toHaveFocus();
    expect(screen.getByTestId("code-editor")).toBeVisible();
  });

  it("keeps only the selected tab in the tab order", () => {
    renderSolver();
    joinRoom();

    const tabs = within(panelTablist()).getAllByRole("tab");
    expect(tabs.map((tab) => tab.getAttribute("tabindex"))).toEqual(["0", "-1", "-1"]);
  });

  it("links each tab to the panel it shows", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinRoom();

    await user.click(panelTab("Code"));
    const panel = screen.getByRole("tabpanel");
    expect(panel).toHaveAttribute("id", panelTab("Code").getAttribute("aria-controls"));
    expect(panel).toHaveAccessibleName("Code");
    expect(within(panel).getByTestId("code-editor")).toBeInTheDocument();
  });

  it("starts on the Problem tab and keeps the saved desktop results tab out of the way", () => {
    localStorage.setItem(
      "codeshare:layout",
      JSON.stringify({
        problemCollapsed: true,
        resultsCollapsed: false,
        activeResultsTab: "results",
      }),
    );
    renderSolver();
    joinRoom();

    expect(panelTab("Problem")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("problem-panel")).toBeVisible();
  });
});

describe("phone toolbar and bottom bar", () => {
  it("keeps Import in the toolbar but moves Run and Submit out and drops the panel toggles", () => {
    renderSolver();
    joinRoom();

    const toolbar = screen.getByTestId("editor-command-bar");
    expect(within(toolbar).getByTestId("solver-import-button")).toBeInTheDocument();
    expect(within(toolbar).queryByTestId("run-code-button")).toBeNull();
    expect(within(toolbar).queryByTestId("submit-code-button")).toBeNull();
    expect(screen.queryByTestId("toggle-problem-panel")).toBeNull();
    expect(screen.queryByTestId("toggle-results-panel")).toBeNull();
    expect(screen.getAllByTestId("run-code-button")).toHaveLength(1);
  });

  it("opens the AI chat from the bottom bar on any panel", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinRoom();

    await user.click(screen.getByTestId("open-interviewer-button"));

    expect(panelTab("Results")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("results-tab-interviewer")).toHaveAttribute("aria-selected", "true");
  });

  it("keeps the unread count while the chat is hidden and clears it once shown", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinRoom();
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
    // Coming online picks the chat as the results tab, but Results stays collapsed.
    expect(panelTab("Problem")).toHaveAttribute("aria-selected", "true");

    act(() => {
      mocks.socket.trigger(SocketEvents.INTERVIEWER_MESSAGE, chatMessage("m1", "Hello there."));
    });
    const button = screen.getByTestId("open-interviewer-button");
    expect(button).toHaveTextContent("AI interviewer1");
    expect(button).toHaveAccessibleName("AI interviewer, 1 unread message");
    await user.click(panelTab("Code"));
    act(() => {
      mocks.socket.trigger(SocketEvents.INTERVIEWER_MESSAGE, chatMessage("m2", "Next question."));
    });
    expect(button).toHaveAccessibleName("AI interviewer, 2 unread messages");
    // R-9: the badge takes its font size from a token, not a raw length.
    const rawSizes = [button, ...Array.from(button.querySelectorAll("*"))].flatMap((element) =>
      Array.from(element.classList).filter((name) =>
        /^text-\[(?:length:)?\d+(?:\.\d+)?(?:px|rem|em)\]$/.test(name),
      ),
    );
    expect(rawSizes).toEqual([]);

    await user.click(button);
    expect(screen.getByText("Hello there.")).toBeVisible();
    expect(screen.getByTestId("open-interviewer-button")).toHaveTextContent(/^AI interviewer$/);
  });
});

describe("SolverToolbar options", () => {
  function renderToolbar(options: { showExecution?: boolean; showPanelToggles?: boolean }) {
    return render(
      <SolverToolbar
        onRun={vi.fn()}
        onSubmit={vi.fn()}
        onRequestReveal={vi.fn()}
        onOpenImport={vi.fn()}
        onToggleProblemPanel={vi.fn()}
        onToggleResultsPanel={vi.fn()}
        actionsDisabled={false}
        executionDisabled={false}
        importDisabled={false}
        solutionAvailable={true}
        connected={true}
        canImport={true}
        canRevealSolution={true}
        problemCollapsed={true}
        resultsCollapsed={false}
        {...options}
      />,
    );
  }

  it("names the icon-only panel toggles by what they do", () => {
    renderToolbar({});
    expect(screen.getByTestId("toggle-problem-panel")).toHaveAccessibleName("Show problem panel");
    expect(screen.getByTestId("toggle-results-panel")).toHaveAccessibleName("Hide results panel");
  });

  it("hides Run and Submit and the panel toggles when asked", () => {
    renderToolbar({ showExecution: false, showPanelToggles: false });
    expect(screen.queryByTestId("run-code-button")).toBeNull();
    expect(screen.queryByTestId("submit-code-button")).toBeNull();
    expect(screen.queryByTestId("toggle-problem-panel")).toBeNull();
    expect(screen.getByTestId("reveal-solution-button")).toBeInTheDocument();
    expect(screen.getByTestId("solver-import-button")).toBeInTheDocument();
  });
});
