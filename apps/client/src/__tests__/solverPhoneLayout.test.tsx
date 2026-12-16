/// <reference types="node" />

import { SocketEvents } from "@codeshare/shared";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockSocket } from "./utils/mock-socket.ts";
import { joinedAt, problemLoadedAt, syncAt } from "./utils/roomOrderFixtures.ts";

// Acceptance tests for longrun ux-fixes task t25-solver-phone.
// AC-F5: below 768px the Solver shows 1 panel at a time with tabs for Problem, Code and
// Results, and Run and Submit sit in a bar at the bottom.
// AC-F48: the toolbar wraps (no fixed height, nothing clipped) and the results panel
// starts collapsed on narrow screens.
// R-8: every control in the phone layout has an accessible name.
// Client tests run without CSS, so width-dependent layout is tested with a mocked
// matchMedia and the toolbar's wrapping with the classes it uses (SPEC "How each kind
// of criterion is tested").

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

const PHONE_WIDTH = 375;
const BELOW_BREAKPOINT = 767;
const BREAKPOINT = 768;
const DESKTOP_WIDTH = 1280;

// ---------------------------------------------------------------------------
// matchMedia mock that evaluates width queries against a simulated viewport.

let viewportWidth = DESKTOP_WIDTH;
const mediaLists = new Set<{ notify: () => void }>();

function toPx(value: string, unit: string): number {
  const n = Number(value);
  return unit === "px" ? n : n * 16;
}

function evaluateCondition(condition: string, width: number): boolean {
  const c = condition.trim().toLowerCase();
  if (c === "" || c === "screen" || c === "all" || c === "only screen") return true;
  const m = /^\((min|max)-width\s*:\s*([\d.]+)(px|em|rem)\)$/.exec(c);
  if (m) {
    const px = toPx(m[2] ?? "0", m[3] ?? "px");
    return m[1] === "min" ? width >= px : width <= px;
  }
  const range = /^\(width\s*(<=|>=|<|>)\s*([\d.]+)(px|em|rem)\)$/.exec(c);
  if (range) {
    const px = toPx(range[2] ?? "0", range[3] ?? "px");
    switch (range[1]) {
      case "<":
        return width < px;
      case "<=":
        return width <= px;
      case ">":
        return width > px;
      default:
        return width >= px;
    }
  }
  return false;
}

function evaluateQuery(query: string, width: number): boolean {
  return query.split(",").some((part) => {
    let p = part.trim().toLowerCase();
    let negate = false;
    if (p.startsWith("not ")) {
      negate = true;
      p = p.slice(4);
    }
    const result = p.split(/\s+and\s+/).every((condition) => evaluateCondition(condition, width));
    return negate ? !result : result;
  });
}

type MediaListener = (event: { matches: boolean; media: string }) => void;

function installMatchMedia(): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => {
      const listeners = new Set<MediaListener>();
      const list = {
        get matches() {
          return evaluateQuery(query, viewportWidth);
        },
        media: query,
        onchange: null as MediaListener | null,
        addEventListener: (_type: string, listener: MediaListener) => listeners.add(listener),
        removeEventListener: (_type: string, listener: MediaListener) => listeners.delete(listener),
        addListener: (listener: MediaListener) => listeners.add(listener),
        removeListener: (listener: MediaListener) => listeners.delete(listener),
        dispatchEvent: () => false,
      };
      mediaLists.add({
        notify: () => {
          const event = { matches: list.matches, media: query };
          for (const listener of listeners) listener(event);
          list.onchange?.(event);
        },
      });
      return list;
    }),
  );
}

function setViewportWidth(width: number): void {
  viewportWidth = width;
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
}

function resizeTo(width: number): void {
  act(() => {
    setViewportWidth(width);
    for (const list of mediaLists) list.notify();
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

const USERS = [
  { id: "user-1", displayName: "Alice", role: "peer" as const, connected: true },
  { id: "user-2", displayName: "Bob", role: "peer" as const, connected: true },
];

/** Alice joins a Collaboration room with Bob. Returns the next free state version. */
function joinRoom({ withProblem = true }: { withProblem?: boolean } = {}): number {
  act(() => {
    mocks.socket.trigger("connect");
    mocks.socket.trigger(SocketEvents.USER_JOINED, joinedAt(1, true));
    mocks.socket.trigger(SocketEvents.USER_JOINED, joinedAt(2, false));
    mocks.socket.trigger(
      SocketEvents.ROOM_SYNC,
      syncAt(3, { users: USERS, problemId: withProblem ? "p1" : null }),
    );
    if (withProblem) {
      mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, problemLoadedAt(3, "p1"));
    }
  });
  return 4;
}

function startRun(stateVersion: number) {
  act(() => {
    mocks.socket.trigger(SocketEvents.EXECUTION_STARTED, {
      executionType: "run",
      startedBy: "Bob",
      executionStaleInMs: 30_000,
      stateVersion,
    });
  });
}

// ---------------------------------------------------------------------------
// Visibility helpers

function isVisibleElement(element: Element | null): boolean {
  if (!element) return false;
  try {
    expect(element).toBeVisible();
    return true;
  } catch {
    return false;
  }
}

function anyVisible(elements: Element[]): boolean {
  return elements.some(isVisibleElement);
}

function problemShown(): boolean {
  return anyVisible([
    ...screen.queryAllByTestId("problem-panel"),
    ...screen.queryAllByText("Select a problem to begin."),
  ]);
}

function codeShown(): boolean {
  return anyVisible(screen.queryAllByTestId("code-editor"));
}

function resultsShown(): boolean {
  return anyVisible([
    ...screen.queryAllByRole("tablist", { name: "Results panel", hidden: true }),
    ...screen.queryAllByTestId("testcases-panel"),
    ...screen.queryAllByTestId("results-panel"),
    ...screen.queryAllByTestId("execution-running-state"),
  ]);
}

function shownPanels(): string[] {
  const panels: string[] = [];
  if (problemShown()) panels.push("Problem");
  if (codeShown()) panels.push("Code");
  if (resultsShown()) panels.push("Results");
  return panels;
}

const PANEL_TAB_NAMES = ["Problem", "Code", "Results"] as const;
type PanelTab = (typeof PANEL_TAB_NAMES)[number];

function tabName(tab: HTMLElement): string {
  return (tab.getAttribute("aria-label") ?? tab.textContent ?? "").trim();
}

/** The phone panel tablist: the one whose tabs include "Problem" and "Code". */
function queryPanelTablist(): HTMLElement | null {
  return (
    screen.queryAllByRole("tablist").find((list) => {
      const names = within(list).queryAllByRole("tab").map(tabName);
      return names.includes("Problem") && names.includes("Code");
    }) ?? null
  );
}

function getPanelTablist(): HTMLElement {
  const list = queryPanelTablist();
  if (!list) throw new Error("No tablist with Problem and Code tabs");
  return list;
}

function getPanelTab(name: PanelTab): HTMLElement {
  const tab = within(getPanelTablist())
    .getAllByRole("tab")
    .find((t) => tabName(t) === name);
  if (!tab) throw new Error(`No "${name}" panel tab`);
  return tab;
}

function visibleByTestId(testId: string): HTMLElement[] {
  return screen.queryAllByTestId(testId).filter(isVisibleElement);
}

function commonAncestor(a: Element, b: Element): Element {
  let current: Element | null = a;
  while (current && !current.contains(b)) current = current.parentElement;
  return current ?? document.body;
}

function emittedEvents(): string[] {
  return mocks.socket.emit.mock.calls.map(([event]) => String(event));
}

beforeEach(() => {
  sessionStorage.setItem("displayName", "Alice");
  localStorage.clear();
  mediaLists.clear();
  setViewportWidth(DESKTOP_WIDTH);
  installMatchMedia();
});

afterEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  mocks.socket.reset();
  mediaLists.clear();
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// AC-F5

describe("AC-F5: the Solver shows 1 panel with tabs below 768px", () => {
  it.each([
    ["phone", PHONE_WIDTH],
    ["767px", BELOW_BREAKPOINT],
  ])("shows Problem, Code and Results tabs in that order (%s)", (_label, width) => {
    setViewportWidth(width);
    renderSolver();
    joinRoom();

    const tabs = within(getPanelTablist()).getAllByRole("tab");
    expect(tabs.map(tabName)).toEqual(["Problem", "Code", "Results"]);
  });

  it("shows exactly 1 panel, the one whose tab is selected", () => {
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    joinRoom();

    const panels = shownPanels();
    expect(panels).toHaveLength(1);
    const selected = within(getPanelTablist())
      .getAllByRole("tab")
      .filter((tab) => tab.getAttribute("aria-selected") === "true");
    expect(selected.map(tabName)).toEqual(panels);
  });

  it("switches the shown panel when a tab is clicked, and marks only that tab selected", async () => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    joinRoom();

    for (const name of ["Problem", "Results", "Code", "Problem"] as const) {
      await user.click(getPanelTab(name));
      expect(shownPanels()).toEqual([name]);
      for (const other of PANEL_TAB_NAMES) {
        expect(getPanelTab(other)).toHaveAttribute(
          "aria-selected",
          other === name ? "true" : "false",
        );
      }
    }
  });

  it("shows the problem in the Problem panel and the editor in the Code panel", async () => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    joinRoom();

    await user.click(getPanelTab("Problem"));
    expect(screen.getByTestId("problem-title")).toBeVisible();
    expect(screen.getByTestId("problem-title")).toHaveTextContent("Problem p1");

    await user.click(getPanelTab("Code"));
    expect(screen.getByTestId("code-editor")).toBeVisible();
    expect(isVisibleElement(screen.queryByTestId("problem-title"))).toBe(false);
  });

  it("keeps Run and Submit in 1 bar below the shown panel on every tab", async () => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    joinRoom();

    const panelElement: Record<PanelTab, () => HTMLElement | undefined> = {
      Problem: () => visibleByTestId("problem-panel")[0],
      Code: () => visibleByTestId("code-editor")[0],
      Results: () =>
        screen.queryAllByRole("tablist", { name: "Results panel" }).find(isVisibleElement),
    };

    for (const name of PANEL_TAB_NAMES) {
      await user.click(getPanelTab(name));
      const runs = visibleByTestId("run-code-button");
      const submits = visibleByTestId("submit-code-button");
      expect(runs, `1 visible Run button on the ${name} tab`).toHaveLength(1);
      expect(submits, `1 visible Submit button on the ${name} tab`).toHaveLength(1);
      const run = runs[0] as HTMLElement;
      const submit = submits[0] as HTMLElement;
      expect(run).toBeEnabled();
      expect(submit).toBeEnabled();

      // The bar is at the bottom: after the shown panel, and outside it.
      const panel = panelElement[name]();
      expect(panel, `the ${name} panel is shown`).toBeDefined();
      expect((panel as HTMLElement).contains(run)).toBe(false);
      // Run and Submit share 1 bar, which doesn't hold the panel.
      expect(commonAncestor(run, submit).contains(panel as HTMLElement)).toBe(false);
      expect(
        (panel as HTMLElement).compareDocumentPosition(run) & Node.DOCUMENT_POSITION_FOLLOWING,
        `Run comes after the ${name} panel`,
      ).toBeTruthy();
    }
  });

  it("runs and submits from the bottom bar on the Problem tab and brings Results to the front", async () => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    joinRoom();

    await user.click(getPanelTab("Problem"));
    await user.click(visibleByTestId("run-code-button")[0] as HTMLElement);
    expect(emittedEvents()).toContain(SocketEvents.CODE_RUN);
    expect(shownPanels()).toEqual(["Results"]);
    expect(getPanelTab("Results")).toHaveAttribute("aria-selected", "true");

    await user.click(getPanelTab("Code"));
    await user.click(visibleByTestId("submit-code-button")[0] as HTMLElement);
    expect(emittedEvents()).toContain(SocketEvents.CODE_SUBMIT);
    expect(shownPanels()).toEqual(["Results"]);
  });

  it("brings Results to the front when the partner starts a run", async () => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    const version = joinRoom();

    await user.click(getPanelTab("Code"));
    startRun(version);

    expect(shownPanels()).toEqual(["Results"]);
    expect(screen.getByTestId("execution-running-state")).toBeVisible();
  });

  it("disables Run and Submit in the bottom bar until a problem is picked", async () => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    joinRoom({ withProblem: false });

    await user.click(getPanelTab("Problem"));
    expect(screen.getByText("Select a problem to begin.")).toBeVisible();
    const run = visibleByTestId("run-code-button");
    const submit = visibleByTestId("submit-code-button");
    expect(run).toHaveLength(1);
    expect(submit).toHaveLength(1);
    expect(run[0]).toBeDisabled();
    expect(submit[0]).toBeDisabled();

    await user.click(run[0] as HTMLElement);
    expect(emittedEvents()).not.toContain(SocketEvents.CODE_RUN);
    expect(emittedEvents()).not.toContain(SocketEvents.CODE_SUBMIT);
  });

  it("shows all panels side by side again when the window widens to 768px", () => {
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    joinRoom();
    expect(queryPanelTablist()).not.toBeNull();
    expect(shownPanels()).toHaveLength(1);

    resizeTo(BREAKPOINT);

    expect(queryPanelTablist()).toBeNull();
    expect(shownPanels()).toEqual(["Problem", "Code", "Results"]);
    expect(visibleByTestId("run-code-button")).toHaveLength(1);
    expect(visibleByTestId("submit-code-button")).toHaveLength(1);
  });

  it("switches to 1 panel with tabs when the window narrows below 768px", () => {
    renderSolver();
    joinRoom();
    expect(queryPanelTablist()).toBeNull();
    expect(shownPanels()).toEqual(["Problem", "Code", "Results"]);

    resizeTo(BELOW_BREAKPOINT);

    expect(queryPanelTablist()).not.toBeNull();
    expect(shownPanels()).toHaveLength(1);
    expect(visibleByTestId("run-code-button")).toHaveLength(1);
    expect(visibleByTestId("submit-code-button")).toHaveLength(1);
  });

  it.each([
    ["narrows below", DESKTOP_WIDTH, BELOW_BREAKPOINT],
    ["widens to", PHONE_WIDTH, BREAKPOINT],
  ])("AC-M7b: keeps the Add Test Case values when the window %s 768px", async (_l, from, to) => {
    const user = userEvent.setup();
    setViewportWidth(from);
    renderSolver();
    joinRoom();
    if (queryPanelTablist()) await user.click(getPanelTab("Results"));
    await user.click(screen.getByRole("tab", { name: /^Test Cases/ }));
    await user.type(screen.getByLabelText("n"), "42");

    resizeTo(to);
    if (queryPanelTablist()) await user.click(getPanelTab("Results"));
    const tab = screen.getByRole("tab", { name: /^Test Cases/ });
    if (tab.getAttribute("aria-selected") !== "true") await user.click(tab);

    expect((screen.getByLabelText("n") as HTMLInputElement).value).toBe("42");
  });

  it("R-8: every button and tab in the phone layout has an accessible name", async () => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    joinRoom();

    for (const name of PANEL_TAB_NAMES) {
      await user.click(getPanelTab(name));
      for (const control of [...screen.queryAllByRole("button"), ...screen.queryAllByRole("tab")]) {
        expect(control).toHaveAccessibleName();
      }
    }
    expect(visibleByTestId("run-code-button")[0]).toHaveAccessibleName(/Run/);
    expect(visibleByTestId("submit-code-button")[0]).toHaveAccessibleName(/Submit/);
  });
});

// ---------------------------------------------------------------------------
// AC-F48

function classesOf(element: Element): string[] {
  return (element.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
}

/** Unprefixed classes only: responsive and state variants don't apply at every size. */
function baseClasses(element: Element): string[] {
  return classesOf(element).filter((cls) => !cls.includes(":"));
}

function renderToolbar() {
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
      problemCollapsed={false}
      resultsCollapsed={false}
    />,
  );
}

function expectToolbarWraps(toolbar: HTMLElement): void {
  const classes = baseClasses(toolbar);
  expect(classes, "the toolbar wraps its controls").toContain("flex-wrap");
  for (const cls of classes) {
    expect(cls, "a fixed height cuts off wrapped rows").not.toMatch(/^h-(?:\d|\[|px$|\()/);
    expect(cls, "a max height cuts off wrapped rows").not.toMatch(/^max-h-/);
    expect(cls, "clipping hides controls").not.toMatch(/^overflow(?:-[xy])?-(?:hidden|clip)$/);
    expect(cls, "nowrap keeps controls on 1 line").not.toMatch(
      /^(?:flex-nowrap|whitespace-nowrap)$/,
    );
  }
  const style = toolbar.getAttribute("style") ?? "";
  expect(style).not.toMatch(/(?:^|;)\s*(?:height|max-height)\s*:/);
  expect(style).not.toMatch(/overflow(?:-[xy])?\s*:\s*(?:hidden|clip)/);
}

describe("AC-F48: the toolbar wraps and results start collapsed on narrow screens", () => {
  it("lets the toolbar wrap onto more rows with no fixed height or clipping", () => {
    renderToolbar();
    const toolbar = screen.getByTestId("editor-command-bar");
    expectToolbarWraps(toolbar);
    // Every control is rendered inside the toolbar.
    for (const testId of [
      "run-code-button",
      "submit-code-button",
      "reveal-solution-button",
      "solver-import-button",
      "toggle-problem-panel",
      "toggle-results-panel",
    ]) {
      expect(within(toolbar).getByTestId(testId)).toBeInTheDocument();
    }
  });

  it("keeps every toolbar control in the wrapping toolbar of the Solver page", () => {
    renderSolver();
    joinRoom();
    const toolbar = screen.getByTestId("editor-command-bar");
    expectToolbarWraps(toolbar);
  });

  it.each([
    ["phone", PHONE_WIDTH],
    ["767px", BELOW_BREAKPOINT],
  ])("starts with the results panel collapsed (%s)", (_label, width) => {
    setViewportWidth(width);
    renderSolver();
    joinRoom();

    expect(queryPanelTablist()).not.toBeNull();
    expect(resultsShown()).toBe(false);
    expect(getPanelTab("Results")).toHaveAttribute("aria-selected", "false");
  });

  it("starts collapsed even when the saved layout had the results open on the Results tab", () => {
    localStorage.setItem(
      "codeshare:layout",
      JSON.stringify({
        problemCollapsed: false,
        resultsCollapsed: false,
        activeResultsTab: "results",
      }),
    );
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    joinRoom();

    expect(queryPanelTablist()).not.toBeNull();
    expect(resultsShown()).toBe(false);
    expect(getPanelTab("Results")).toHaveAttribute("aria-selected", "false");
  });

  it("opens the collapsed results when the Results tab is picked", async () => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    joinRoom();
    expect(resultsShown()).toBe(false);

    await user.click(getPanelTab("Results"));

    expect(resultsShown()).toBe(true);
    expect(screen.getByRole("tablist", { name: "Results panel" })).toBeVisible();
  });
});
