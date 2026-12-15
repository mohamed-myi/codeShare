/// <reference types="node" />

import { SocketEvents } from "@codeshare/shared";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockSocket } from "./utils/mock-socket.ts";
import { joinedAt, PENDING_HINT, problemLoadedAt, syncAt } from "./utils/roomOrderFixtures.ts";

// Acceptance tests for longrun ux-fixes task d1-notice-bottom.
// AC-D1: the notice overlay sits at the bottom of the viewport. It never covers the header,
// the Solver toolbar row, or Run and Submit. Below 768px in the Solver it sits above the
// bottom action bar.
// AC-D3: below 768px, when a hint starts streaming, the Solver brings the Problem tab forward,
// so the hint is shown and announced.
// R-13: room state sent on a join, a reload or a reconnect never moves the person.
// Client tests run without CSS, so the position is checked through the classes and inline
// styles that place the overlay (SPEC "How each kind of criterion is tested").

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

import { NoticeStack } from "../components/NoticeStack.tsx";
import { SolverPage } from "../pages/SolverPage.tsx";
import { NoticeProvider } from "../providers/NoticeProvider.tsx";
import { RoomProvider } from "../providers/RoomProvider.tsx";

mocks.socket = createMockSocket();

const PHONE_WIDTH = 375;
const DESKTOP_WIDTH = 1280;

// ---------------------------------------------------------------------------
// matchMedia mock for min-width and max-width queries against a simulated viewport.

let viewportWidth = DESKTOP_WIDTH;

function evaluateQuery(query: string, width: number): boolean {
  // "not all and (...)" is the exact opposite of the condition after it.
  const negated = /^\s*not all and\s+/i.exec(query);
  if (negated) return !evaluateQuery(query.slice(negated[0].length), width);
  return query.split(",").some((part) =>
    part
      .trim()
      .toLowerCase()
      .split(/\s+and\s+/)
      .every((condition) => {
        const c = condition.trim();
        if (c === "" || c === "screen" || c === "all" || c === "only screen") return true;
        const m = /^\((min|max)-width\s*:\s*([\d.]+)(px|em|rem)\)$/.exec(c);
        if (!m) return false;
        const px = Number(m[2]) * (m[3] === "px" ? 1 : 16);
        return m[1] === "min" ? width >= px : width <= px;
      }),
  );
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
function joinRoom(): number {
  act(() => {
    mocks.socket.trigger("connect");
    mocks.socket.trigger(SocketEvents.USER_JOINED, joinedAt(1, true));
    mocks.socket.trigger(SocketEvents.USER_JOINED, joinedAt(2, false));
    mocks.socket.trigger(SocketEvents.ROOM_SYNC, syncAt(3, { users: USERS, problemId: "p1" }));
    mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, problemLoadedAt(3, "p1"));
  });
  return 4;
}

function hintChunk(text: string) {
  act(() => {
    mocks.socket.trigger(SocketEvents.HINT_CHUNK, { text });
  });
}

function getPanelTab(name: "Problem" | "Code" | "Results"): HTMLElement {
  const list = screen.getByRole("tablist", { name: "Solver panels" });
  const tab = within(list)
    .getAllByRole("tab")
    .find((t) => (t.textContent ?? "").trim() === name);
  if (!tab) throw new Error(`No "${name}" panel tab`);
  return tab;
}

function selectedPanel(): string {
  const list = screen.getByRole("tablist", { name: "Solver panels" });
  const selected = within(list)
    .getAllByRole("tab")
    .filter((t) => t.getAttribute("aria-selected") === "true");
  return selected.map((t) => (t.textContent ?? "").trim()).join(",");
}

// ---------------------------------------------------------------------------
// Position helpers

function classesMatching(element: Element, pattern: RegExp): string[] {
  return Array.from(element.classList).filter((name) => pattern.test(name.replace(/^.*:/, "")));
}

/** Classes that pin an edge: top-*, bottom-*, inset-y-*, inset-0 or inset-[...]. */
const TOP_CLASS = /^-?(top-|inset-y-|inset-\d|inset-\[)/;
const BOTTOM_CLASS = /^-?(bottom-|inset-y-|inset-\d|inset-\[)/;

function isAnchoredToTop(stack: HTMLElement): boolean {
  return classesMatching(stack, TOP_CLASS).length > 0 || stack.style.top !== "";
}

function isAnchoredToBottom(stack: HTMLElement): boolean {
  return classesMatching(stack, BOTTOM_CLASS).length > 0 || stack.style.bottom !== "";
}

/**
 * Everything the page can use to set the overlay's bottom offset: the stack's bottom classes
 * and inline style, and inline custom properties on the root and body.
 */
function bottomPlacement(stack: HTMLElement): string {
  return JSON.stringify({
    classes: classesMatching(stack, /^-?(bottom-|inset-|pb-|mb-)/).sort(),
    stackStyle: stack.getAttribute("style") ?? "",
    rootStyle: document.documentElement.getAttribute("style") ?? "",
    bodyStyle: document.body.getAttribute("style") ?? "",
  });
}

beforeEach(() => {
  sessionStorage.setItem("displayName", "Alice");
  localStorage.clear();
  setViewportWidth(DESKTOP_WIDTH);
  installMatchMedia();
});

afterEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  mocks.socket.reset();
  document.documentElement.removeAttribute("style");
  document.body.removeAttribute("style");
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// AC-D1

describe("AC-D1: the notice overlay sits at the bottom of the viewport", () => {
  it("anchors the overlay to the bottom edge and not to the top", () => {
    render(
      <NoticeStack
        alertRef={() => {}}
        politeRef={() => {}}
        alerts={null}
        polite={null}
        hasAlerts={true}
      />,
    );

    const stack = screen.getByTestId("notice-stack");
    expect(stack).toHaveClass("fixed");
    expect(isAnchoredToTop(stack), `top-anchored classes: ${stack.className}`).toBe(false);
    expect(isAnchoredToBottom(stack), `classes: ${stack.className}`).toBe(true);
    // It keeps both live regions.
    expect(within(stack).getByRole("alert")).toBeInTheDocument();
    expect(within(stack).getByRole("status")).toHaveAttribute("aria-live", "polite");
  });

  it("sits at the bottom in the desktop Solver, clear of the header and the toolbar row", () => {
    setViewportWidth(DESKTOP_WIDTH);
    renderSolver();
    joinRoom();

    const stack = screen.getByTestId("notice-stack");
    expect(isAnchoredToTop(stack), `top-anchored classes: ${stack.className}`).toBe(false);
    expect(isAnchoredToBottom(stack), `classes: ${stack.className}`).toBe(true);
  });

  it("is raised above the bottom action bar in the Solver below 768px", () => {
    setViewportWidth(DESKTOP_WIDTH);
    const desktop = renderSolver();
    joinRoom();
    const desktopPlacement = bottomPlacement(screen.getByTestId("notice-stack"));
    desktop.unmount();
    mocks.socket.reset();
    document.documentElement.removeAttribute("style");
    document.body.removeAttribute("style");

    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    joinRoom();

    expect(screen.getByTestId("solver-action-bar")).toBeInTheDocument();
    const stack = screen.getByTestId("notice-stack");
    expect(isAnchoredToTop(stack), `top-anchored classes: ${stack.className}`).toBe(false);
    expect(isAnchoredToBottom(stack), `classes: ${stack.className}`).toBe(true);
    // The overlay's bottom offset changes while the phone action bar shows.
    expect(bottomPlacement(stack)).not.toBe(desktopPlacement);
  });
});

// ---------------------------------------------------------------------------
// AC-D3

describe("AC-D3: a streaming hint brings the Problem tab forward below 768px", () => {
  it("moves from Code to Problem when a hint starts streaming, and shows the hint", async () => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    joinRoom();

    await user.click(getPanelTab("Code"));
    expect(selectedPanel()).toBe("Code");

    hintChunk("Try a hash map");

    expect(selectedPanel()).toBe("Problem");
    expect(screen.getByTestId("hint-output")).toBeVisible();
    expect(screen.getByTestId("hint-output")).toHaveTextContent("Try a hash map");
  });

  it("moves from Results to Problem when a hint starts streaming", async () => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    joinRoom();

    await user.click(getPanelTab("Results"));
    expect(selectedPanel()).toBe("Results");

    hintChunk("Think about sorting");

    expect(selectedPanel()).toBe("Problem");
    expect(screen.getByTestId("hint-output")).toBeVisible();
  });

  it("only switches at the start of the stream, not on every later chunk", async () => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    joinRoom();

    await user.click(getPanelTab("Code"));
    hintChunk("Try ");
    expect(selectedPanel()).toBe("Problem");

    await user.click(getPanelTab("Code"));
    hintChunk("a hash map");

    expect(selectedPanel()).toBe("Code");
  });

  it("switches again when a later hint starts streaming", async () => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    const version = joinRoom();

    await user.click(getPanelTab("Code"));
    hintChunk("First hint");
    expect(selectedPanel()).toBe("Problem");
    act(() => {
      mocks.socket.trigger(SocketEvents.HINT_DONE, {
        fullHint: "First hint",
        hintsRemaining: 1,
        stateVersion: version,
      });
    });

    await user.click(getPanelTab("Code"));
    expect(selectedPanel()).toBe("Code");
    hintChunk("Second hint");

    expect(selectedPanel()).toBe("Problem");
  });

  it("opens the peer AI panel from the phone bar in Collaboration", async () => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    joinRoom();
    await user.click(
      within(screen.getByTestId("solver-action-bar")).getByRole("button", {
        name: "AI interviewer",
      }),
    );
    expect(
      screen.getByText(
        "The AI interviewer watches your code as you type, asks the questions a real interviewer would, and scores the session when you end it.",
      ),
    ).toBeVisible();
  });

  it("starts the pending countdown on a reconnect without a live notice", () => {
    vi.useFakeTimers();
    try {
      setViewportWidth(PHONE_WIDTH);
      renderSolver();
      const version = joinRoom();
      act(() => {
        mocks.socket.trigger(
          SocketEvents.ROOM_SYNC,
          syncAt(version, {
            users: USERS,
            pendingHintRequest: PENDING_HINT,
            hintRequestExpiresInMs: 4300,
          }),
        );
      });
      expect(screen.getByTestId("hint-consent-card")).toHaveTextContent("5 s left.");
      expect(screen.queryByRole("button", { name: "Review" })).toBeNull();
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(screen.getByTestId("hint-consent-card")).toHaveTextContent("4 s left.");
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not move the person for a hint request that hasn't started streaming", async () => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    const version = joinRoom();

    await user.click(getPanelTab("Code"));
    act(() => {
      mocks.socket.trigger(SocketEvents.HINT_PENDING, {
        ...PENDING_HINT,
        displayName: "Bob",
        hintsUsed: 0,
        hintLimit: 2,
        stateVersion: version,
      });
    });

    expect(selectedPanel()).toBe("Code");
  });

  it("does not move the person when a reconnect sends room state with a hint streaming (R-13)", async () => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    const version = joinRoom();

    await user.click(getPanelTab("Code"));
    act(() => {
      mocks.socket.trigger(
        SocketEvents.ROOM_SYNC,
        syncAt(version, { users: USERS, problemId: "p1", hintStreamActive: true }),
      );
    });

    expect(selectedPanel()).toBe("Code");
  });
});
