/// <reference types="node" />

import { ExecutionErrorType, SocketEvents } from "@codeshare/shared";
import { act, render, renderHook, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ReactNode, useLayoutEffect } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockSocket } from "./utils/mock-socket.ts";
import { joinedAt, problemLoadedAt, syncAt } from "./utils/roomOrderFixtures.ts";

// Acceptance tests for longrun live-test-fixes task e01-solver-panels (unit and component part).
// The real library, sizes, outlines and colors are checked in e2e/tests/90-solver-panels.spec.ts
// (R-17). These tests mock react-resizable-panels 4 with its real handle shape: sizes are
// percent strings (a number is pixels), `resize` takes a size, and `onResize` reports every
// size change, also the ones the library makes on its own (keyboard, double click, drag).
// AC-M6a: the toggle labels follow the panels, whatever collapsed or opened them.
// AC-M6b: opening a collapsed panel gives it its last open size, or its default size.
// AC-L35, AC-XE1: the minimum sizes are percentages of the Solver width and column height.
// AC-XE2: after a reload both panels are open; the stored layout keeps only the results tab,
// and a layout saved by an earlier release still loads.
// AC-NE1: exactly 1 of the phone query and the chat column query matches at every width.
// AC-L45: below 768 px the notice offset is set before the browser first paints.

interface PanelSizeArg {
  asPercentage: number;
  inPixels: number;
}

interface PanelRecord {
  props: Record<string, unknown>;
  size: number;
  savedBeforeCollapse: number | null;
  rejectedResizes: unknown[];
  apply: (next: number) => void;
}

const mocks = vi.hoisted(() => ({
  socket: null as unknown as ReturnType<typeof import("./utils/mock-socket.ts").createMockSocket>,
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  panels: new Map<string, PanelRecord>(),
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

// A stand-in for react-resizable-panels 4.11 with its public handle. Like the real library,
// `expand()` only restores a size that the API's own `collapse()` saved; otherwise it opens
// the panel to its minimum.
vi.mock("react-resizable-panels", async () => {
  const React = await import("react");

  /** Percent strings ("40%", or "40" without a unit). A number means pixels in version 4. */
  function percentOf(value: unknown): number | null {
    if (typeof value !== "string") return null;
    const match = /^\s*(\d+(?:\.\d+)?)\s*%?\s*$/.exec(value);
    return match ? Number(match[1]) : null;
  }

  function Panel(props: Record<string, unknown> & { children?: ReactNode }) {
    const id = String(props.id ?? "unknown");
    const [, rerender] = React.useReducer((n: number) => n + 1, 0);
    const recordRef = React.useRef<PanelRecord | null>(null);
    if (!recordRef.current) {
      const record: PanelRecord = {
        props,
        size: percentOf(props.defaultSize) ?? Number.NaN,
        savedBeforeCollapse: null,
        rejectedResizes: [],
        apply: () => {},
      };
      recordRef.current = record;
    }
    const record = recordRef.current;
    record.props = props;
    mocks.panels.set(id, record);

    const collapsedPercent = () => percentOf(record.props.collapsedSize) ?? 0;
    const minPercent = () => percentOf(record.props.minSize) ?? 0;
    const isCollapsed = () =>
      record.props.collapsible === true && record.size <= collapsedPercent();

    record.apply = (next: number) => {
      const prev = record.size;
      record.size = next;
      rerender();
      const onResize = record.props.onResize as
        | ((size: PanelSizeArg, panelId: string, prevSize: PanelSizeArg | undefined) => void)
        | undefined;
      onResize?.({ asPercentage: next, inPixels: next * 10 }, id, {
        asPercentage: prev,
        inPixels: prev * 10,
      });
    };

    React.useImperativeHandle(props.panelRef as React.Ref<unknown> | undefined, () => ({
      isCollapsed,
      collapse: () => {
        if (record.props.collapsible !== true || isCollapsed()) return;
        record.savedBeforeCollapse = record.size;
        record.apply(collapsedPercent());
      },
      expand: () => {
        if (!isCollapsed()) return;
        record.apply(record.savedBeforeCollapse ?? minPercent());
      },
      resize: (size: unknown) => {
        const percent = percentOf(size);
        if (percent === null) {
          record.rejectedResizes.push(size);
          return;
        }
        if (record.props.collapsible === true && percent <= collapsedPercent()) {
          record.apply(collapsedPercent());
          return;
        }
        record.apply(Math.max(percent, minPercent()));
      },
      getSize: () => ({ asPercentage: record.size, inPixels: record.size * 10 }),
    }));

    // The real library reports the first size on mount, with no previous size.
    React.useEffect(() => {
      const onResize = record.props.onResize as
        | ((size: PanelSizeArg, panelId: string, prevSize: PanelSizeArg | undefined) => void)
        | undefined;
      onResize?.({ asPercentage: record.size, inPixels: record.size * 10 }, id, undefined);
    }, []);

    return (
      <div data-testid={`panel-${id}`} data-size={String(record.size)}>
        {props.children}
      </div>
    );
  }

  return {
    Panel,
    Group: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
    Separator: (props: { id?: string; className?: string; "aria-label"?: string }) => (
      // biome-ignore lint/a11y/useSemanticElements: mirrors the library's focusable separator div
      <div
        role="separator"
        tabIndex={0}
        aria-valuenow={50}
        aria-valuemin={0}
        aria-valuemax={100}
        data-testid={props.id ?? "resize-handle"}
        className={props.className}
        aria-label={props["aria-label"]}
      />
    ),
  };
});

import { useLayoutState } from "../hooks/useLayoutState.ts";
import { SolverPage } from "../pages/SolverPage.tsx";
import { NoticeProvider } from "../providers/NoticeProvider.tsx";
import { RoomProvider } from "../providers/RoomProvider.tsx";

mocks.socket = createMockSocket();

const DESKTOP_WIDTH = 1280;
const PHONE_WIDTH = 375;
const LAYOUT_KEY = "codeshare:layout";

// ---------------------------------------------------------------------------
// matchMedia mock: media type, "not" and "only", width features in px, em and rem, also as
// range syntax, and fractional viewport widths.

let viewportWidth = DESKTOP_WIDTH;

function toPx(value: string, unit: string | undefined): number {
  return Number(value) * (unit === "em" || unit === "rem" ? 16 : 1);
}

function evaluateCondition(condition: string, width: number): boolean {
  if (condition === "all" || condition === "screen" || condition === "") return true;
  if (condition === "print") return false;
  const feature = /^\((min|max)-width\s*:\s*([\d.]+)(px|em|rem)?\)$/.exec(condition);
  if (feature) {
    const px = toPx(feature[2] ?? "0", feature[3]);
    return feature[1] === "min" ? width >= px : width <= px;
  }
  const range = /^\(width\s*(<=|>=|<|>)\s*([\d.]+)(px|em|rem)?\)$/.exec(condition);
  if (range) {
    const px = toPx(range[2] ?? "0", range[3]);
    if (range[1] === "<") return width < px;
    if (range[1] === "<=") return width <= px;
    if (range[1] === ">") return width > px;
    return width >= px;
  }
  // Other features (prefers-reduced-motion, prefers-color-scheme) don't match here.
  return false;
}

function evaluateQuery(query: string, width: number): boolean {
  return query.split(",").some((part) => {
    let rest = part.trim().toLowerCase();
    let negate = false;
    if (rest.startsWith("not ")) {
      negate = true;
      rest = rest.slice(4).trim();
    } else if (rest.startsWith("only ")) {
      rest = rest.slice(5).trim();
    }
    const result = rest
      .split(/\s+and\s+/)
      .every((condition) => evaluateCondition(condition.trim(), width));
    return negate ? !result : result;
  });
}

function installMatchMedia(): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      get matches() {
        return evaluateQuery(query, viewportWidth);
      },
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })),
  );
}

function setViewportWidth(width: number): void {
  viewportWidth = width;
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
}

// ---------------------------------------------------------------------------
// Room helpers

function renderSolver(extra: ReactNode = null) {
  return render(
    <MemoryRouter initialEntries={["/room/abc-xyz/session/solve"]}>
      <Routes>
        <Route
          path="/room/:roomCode/session/solve"
          element={
            <NoticeProvider>
              <RoomProvider>
                <SolverPage />
                {extra}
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

let version = 1;

/** Alice joins a Collaboration room with Bob, with a problem loaded. */
function joinCollaboration(): void {
  act(() => {
    mocks.socket.trigger("connect");
    mocks.socket.trigger(SocketEvents.USER_JOINED, joinedAt(1, true));
    mocks.socket.trigger(SocketEvents.USER_JOINED, joinedAt(2, false));
    mocks.socket.trigger(SocketEvents.ROOM_SYNC, syncAt(3, { users: USERS, problemId: "p1" }));
    mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, problemLoadedAt(3, "p1"));
  });
  version = 4;
}

/** Alice joins an interview room as the interviewer, with Bob as the candidate. */
function joinInterview(): void {
  act(() => {
    mocks.socket.trigger("connect");
    mocks.socket.trigger(SocketEvents.USER_JOINED, {
      ...joinedAt(1, true),
      role: "interviewer",
      mode: "interview",
    });
    mocks.socket.trigger(SocketEvents.USER_JOINED, {
      ...joinedAt(2, false),
      role: "candidate",
      mode: "interview",
    });
    mocks.socket.trigger(
      SocketEvents.ROOM_SYNC,
      syncAt(3, {
        mode: "interview",
        problemId: "p1",
        users: [
          { id: "user-1", displayName: "Alice", role: "interviewer", connected: true },
          { id: "user-2", displayName: "Bob", role: "candidate", connected: true },
        ],
      }),
    );
    mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, problemLoadedAt(3, "p1"));
  });
  version = 4;
}

function runnerUnavailable(): void {
  act(() => {
    mocks.socket.trigger(SocketEvents.EXECUTION_ERROR, {
      errorType: ExecutionErrorType.RUNNER_UNAVAILABLE,
      message: "The code runner is unavailable.",
      stateVersion: version++,
    });
  });
}

function problemToggle(): HTMLElement {
  return screen.getByTestId("toggle-problem-panel");
}

function resultsToggle(): HTMLElement {
  return screen.getByTestId("toggle-results-panel");
}

function panel(id: string): PanelRecord {
  const record = mocks.panels.get(id);
  if (!record) throw new Error(`No panel "${id}" was rendered`);
  return record;
}

/** The library changes a panel's size by itself: a key, a double click or a drag. */
function libraryResize(id: string, percent: number): void {
  act(() => {
    panel(id).apply(percent);
  });
}

/** A size prop must be a percent string; react-resizable-panels 4 reads numbers as pixels. */
function percentProp(id: string, name: "defaultSize" | "minSize"): number | string {
  const value = panel(id).props[name];
  if (typeof value !== "string") return `not a percent string: ${String(value)}`;
  const match = /^\s*(\d+(?:\.\d+)?)\s*%?\s*$/.exec(value);
  return match ? Number(match[1]) : `not a percent string: ${value}`;
}

beforeEach(() => {
  sessionStorage.setItem("displayName", "Alice");
  localStorage.clear();
  mocks.panels.clear();
  version = 1;
  setViewportWidth(DESKTOP_WIDTH);
  installMatchMedia();
});

afterEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  mocks.socket.reset();
  document.documentElement.removeAttribute("style");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------

describe("AC-M6b, AC-L35, AC-XE1: panel sizes are percentages", () => {
  it("gives every panel a percent default and minimum size", () => {
    renderSolver();
    joinCollaboration();

    expect(percentProp("problem", "defaultSize")).toBe(40);
    expect(percentProp("problem", "minSize")).toBe(20);
    expect(percentProp("right-col", "defaultSize")).toBe(60);
    expect(percentProp("right-col", "minSize")).toBe(30);
    expect(percentProp("editor", "defaultSize")).toBe(65);
    expect(percentProp("editor", "minSize")).toBe(25);
    expect(percentProp("results", "defaultSize")).toBe(35);
    expect(percentProp("results", "minSize")).toBe(15);
  });
});

describe("AC-M6a: the toggle labels follow the panels", () => {
  it("reads Show problem panel when the library collapses the problem panel, and Hide when it opens", () => {
    renderSolver();
    joinCollaboration();
    expect(problemToggle()).toHaveAccessibleName("Hide problem panel");

    // Home on "Resize problem panel", a double click on it, or a drag below the minimum.
    libraryResize("problem", 0);
    expect(problemToggle()).toHaveAccessibleName("Show problem panel");

    // End, or a drag that opens it again.
    libraryResize("problem", 45);
    expect(problemToggle()).toHaveAccessibleName("Hide problem panel");
  });

  it("reads Show results panel when the library collapses the results panel, and Hide when it opens", () => {
    renderSolver();
    joinCollaboration();
    expect(resultsToggle()).toHaveAccessibleName("Hide results panel");

    libraryResize("results", 0);
    expect(resultsToggle()).toHaveAccessibleName("Show results panel");

    libraryResize("results", 30);
    expect(resultsToggle()).toHaveAccessibleName("Hide results panel");
  });

  it("keeps the labels in step when the toolbar toggles collapse and open the panels", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinCollaboration();

    await user.click(problemToggle());
    expect(panel("problem").size).toBe(0);
    expect(problemToggle()).toHaveAccessibleName("Show problem panel");

    await user.click(problemToggle());
    expect(panel("problem").size).toBeGreaterThanOrEqual(20);
    expect(problemToggle()).toHaveAccessibleName("Hide problem panel");

    await user.click(resultsToggle());
    expect(panel("results").size).toBe(0);
    expect(resultsToggle()).toHaveAccessibleName("Show results panel");

    await user.click(resultsToggle());
    expect(panel("results").size).toBeGreaterThanOrEqual(15);
    expect(resultsToggle()).toHaveAccessibleName("Hide results panel");
  });
});

describe("AC-M6b: opening a collapsed panel gives it its last open size", () => {
  it("opens the problem panel at its size before the library collapsed it", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinCollaboration();

    libraryResize("problem", 33);
    libraryResize("problem", 0);
    expect(problemToggle()).toHaveAccessibleName("Show problem panel");

    await user.click(problemToggle());

    expect(panel("problem").rejectedResizes).toEqual([]);
    expect(panel("problem").size).toBe(33);
    expect(problemToggle()).toHaveAccessibleName("Hide problem panel");
  });

  it("opens the problem panel at its default size after Home from the default layout", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinCollaboration();

    libraryResize("problem", 0);
    await user.click(problemToggle());

    expect(panel("problem").size).toBe(40);
    expect(problemToggle()).toHaveAccessibleName("Hide problem panel");

    // A second press collapses it again.
    await user.click(problemToggle());
    expect(panel("problem").size).toBe(0);
    expect(problemToggle()).toHaveAccessibleName("Show problem panel");
  });

  it("opens the results panel at its size before the library collapsed it", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinCollaboration();

    libraryResize("results", 28);
    libraryResize("results", 0);
    await user.click(resultsToggle());

    expect(panel("results").rejectedResizes).toEqual([]);
    expect(panel("results").size).toBe(28);
    expect(resultsToggle()).toHaveAccessibleName("Hide results panel");
  });

  it("opens a collapsed results panel at its last open size on Run", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinCollaboration();

    libraryResize("results", 0);
    expect(resultsToggle()).toHaveAccessibleName("Show results panel");

    await user.click(screen.getByTestId("run-code-button"));

    expect(mocks.socket.emit).toHaveBeenCalledWith(SocketEvents.CODE_RUN);
    expect(panel("results").size).toBe(35);
    expect(resultsToggle()).toHaveAccessibleName("Hide results panel");
  });

  it("opens a collapsed results panel at its last open size on Submit", async () => {
    const user = userEvent.setup();
    renderSolver();
    joinCollaboration();

    libraryResize("results", 22);
    libraryResize("results", 0);
    await user.click(screen.getByTestId("submit-code-button"));

    expect(mocks.socket.emit).toHaveBeenCalledWith(SocketEvents.CODE_SUBMIT);
    expect(panel("results").size).toBe(22);
    expect(resultsToggle()).toHaveAccessibleName("Hide results panel");
  });

  it("opens a collapsed results panel at its last open size on a runner error", () => {
    renderSolver();
    joinCollaboration();

    libraryResize("results", 26);
    libraryResize("results", 0);
    runnerUnavailable();

    expect(panel("results").size).toBe(26);
    expect(resultsToggle()).toHaveAccessibleName("Hide results panel");
  });
});

describe("AC-XE2: after a reload both panels are open", () => {
  it("opens both panels after a reload that follows a collapse with the toggles", async () => {
    const user = userEvent.setup();
    const first = renderSolver();
    joinCollaboration();
    await user.click(problemToggle());
    await user.click(resultsToggle());
    expect(problemToggle()).toHaveAccessibleName("Show problem panel");
    expect(resultsToggle()).toHaveAccessibleName("Show results panel");
    first.unmount();
    mocks.socket.reset();
    mocks.panels.clear();

    renderSolver();
    joinCollaboration();

    expect(problemToggle()).toHaveAccessibleName("Hide problem panel");
    expect(resultsToggle()).toHaveAccessibleName("Hide results panel");
    expect(panel("problem").size).toBeGreaterThanOrEqual(20);
    expect(panel("results").size).toBeGreaterThanOrEqual(15);
  });

  it("loads a layout saved by an earlier release with both panels open and its results tab kept", () => {
    localStorage.setItem(
      LAYOUT_KEY,
      JSON.stringify({
        problemCollapsed: true,
        resultsCollapsed: true,
        activeResultsTab: "results",
      }),
    );
    renderSolver();
    joinCollaboration();

    expect(problemToggle()).toHaveAccessibleName("Hide problem panel");
    expect(resultsToggle()).toHaveAccessibleName("Hide results panel");
    expect(panel("problem").size).toBe(40);
    expect(panel("results").size).toBe(35);
    const tabs = screen.getByRole("tablist", { name: "Results panel" });
    expect(within(tabs).getByRole("tab", { name: "Results" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("stores only the results tab, and reads the earlier format and bad data safely", () => {
    localStorage.setItem(
      LAYOUT_KEY,
      JSON.stringify({
        problemCollapsed: true,
        resultsCollapsed: false,
        activeResultsTab: "results",
      }),
    );
    const earlier = renderHook(() => useLayoutState());
    expect(earlier.result.current.state.activeResultsTab).toBe("results");

    act(() => {
      earlier.result.current.setActiveResultsTab("interviewer");
    });
    expect(JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? "null")).toEqual({
      activeResultsTab: "interviewer",
    });
    earlier.unmount();

    // The new format round trips.
    const reloaded = renderHook(() => useLayoutState());
    expect(reloaded.result.current.state.activeResultsTab).toBe("interviewer");
    reloaded.unmount();

    // Bad stored data falls back to the default tab.
    for (const bad of ["not json", JSON.stringify({ activeResultsTab: "elsewhere" }), "null"]) {
      localStorage.setItem(LAYOUT_KEY, bad);
      const hook = renderHook(() => useLayoutState());
      expect(hook.result.current.state.activeResultsTab, bad).toBe("testcases");
      hook.unmount();
    }
  });
});

describe("AC-NE1: exactly 1 of the phone and chat column queries matches", () => {
  it("shows exactly 1 of the phone layout and the chat column at 767, 767.5, 767.99 and 768 px", () => {
    const outcomes: string[] = [];
    for (const width of [767, 767.5, 767.99, 768]) {
      setViewportWidth(width);
      const view = renderSolver();
      joinInterview();
      const phone = screen.queryByRole("tablist", { name: "Solver panels" }) !== null;
      const chatColumn = screen.queryByTestId("interviewer-column") !== null;
      outcomes.push(`${width}: phone=${phone} chatColumn=${chatColumn}`);
      view.unmount();
      mocks.socket.reset();
      mocks.panels.clear();
    }

    expect(outcomes).toEqual([
      "767: phone=true chatColumn=false",
      "767.5: phone=true chatColumn=false",
      "767.99: phone=true chatColumn=false",
      "768: phone=false chatColumn=true",
    ]);
  });
});

describe("AC-L45: the notice offset is set before the first paint below 768 px", () => {
  it("has --notice-bottom-offset set when a later layout effect runs", () => {
    const BAR_HEIGHT = 52;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      const height = this.dataset.testid === "solver-action-bar" ? BAR_HEIGHT : 0;
      return {
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        width: PHONE_WIDTH,
        height,
        right: PHONE_WIDTH,
        bottom: height,
        toJSON: () => ({}),
      } as DOMRect;
    });
    const reads: string[] = [];
    // Runs after the Solver's own layout effects in the same commit, before the browser paints.
    function OffsetProbe() {
      useLayoutEffect(() => {
        reads.push(
          document.documentElement.style.getPropertyValue("--notice-bottom-offset").trim(),
        );
      }, []);
      return null;
    }

    setViewportWidth(PHONE_WIDTH);
    renderSolver(<OffsetProbe />);

    expect(screen.getByTestId("solver-action-bar")).toBeInTheDocument();
    expect(reads).toEqual([`${BAR_HEIGHT}px`]);
  });
});
