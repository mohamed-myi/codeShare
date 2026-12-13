/// <reference types="node" />

import type { RoomState } from "@codeshare/shared";
import { SocketEvents } from "@codeshare/shared";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockSocket } from "./utils/mock-socket.ts";
import { joinedAt, PENDING_HINT, problemLoadedAt, syncAt } from "./utils/roomOrderFixtures.ts";

// Acceptance tests for longrun live-test-fixes task d03-hint-history.
// AC-M3b: after a reload, a reconnect or a late join, the Problem panel shows every delivered
//   hint and the same "Hints remaining: N/M". Request Hint stays disabled when no hints are
//   left. Nothing is announced, no notice shows and the tab doesn't move (R-13).
// AC-M3c: every delivered hint shows in order under its label "Hint 1", "Hint 2"; a new hint is
//   added under the earlier ones, which stay.
// AC-XD2: an AI hint that streams after a delivered hint streams in its own block, under the
//   next label, and never adds text to an earlier hint.
// AC-XD3a: a stream that ends with `hint:error` loses its streamed text; only the delivered
//   hints show.
// AC-M9a: below 768 px a delivered or streaming hint brings the Problem tab forward. A stored
//   hint (`hint:done` with no chunk) moves it, also when a newer room state arrived first. An AI
//   hint moves it at its first chunk and not again at its end.
// AC-M9b: room state with a higher hint count or new hint texts never moves the tab.
// AC-M9c: a live `hint:done` is announced once, with its label, through a polite live region
//   mounted and not hidden before the text arrives, at every width and on every Solver tab.
//   Hints in room state aren't announced.
// R-1: `hintTexts` is validated on the client. R-8, R-13, R-22.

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

const PHONE_WIDTH = 375;
const DESKTOP_WIDTH = 1280;

const HINT_A = "Use a hash map to remember what you have seen.";
const HINT_B = "Store each complement as you walk the array.";

// ---------------------------------------------------------------------------
// matchMedia mock for min-width and max-width queries against a simulated viewport.

let viewportWidth = DESKTOP_WIDTH;

function evaluateQuery(query: string, width: number): boolean {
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

/**
 * Alice joins a Collaboration room with Bob. The room state can carry hints already delivered,
 * as on a reload or a late join. Returns the next free state version.
 */
function joinRoom(overrides: Partial<RoomState> = {}): number {
  act(() => {
    mocks.socket.trigger("connect");
    mocks.socket.trigger(SocketEvents.USER_JOINED, joinedAt(1, true));
    mocks.socket.trigger(SocketEvents.USER_JOINED, joinedAt(2, false));
    mocks.socket.trigger(
      SocketEvents.ROOM_SYNC,
      syncAt(3, { users: USERS, problemId: "p1", ...overrides }),
    );
    mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, problemLoadedAt(3, "p1"));
  });
  return 4;
}

/** Room state at `version`, as a reconnect or a later broadcast sends it. */
function roomSync(version: number, overrides: Partial<RoomState>): void {
  act(() => {
    mocks.socket.trigger(
      SocketEvents.ROOM_SYNC,
      syncAt(version, { users: USERS, problemId: "p1", ...overrides } as Partial<RoomState>),
    );
  });
}

function hintChunk(text: string): void {
  act(() => {
    mocks.socket.trigger(SocketEvents.HINT_CHUNK, { text });
  });
}

function hintDone(fullHint: string, hintsRemaining: number, stateVersion: number): void {
  act(() => {
    mocks.socket.trigger(SocketEvents.HINT_DONE, {
      fullHint,
      hintsRemaining,
      stateVersion,
      problemId: "p1",
    });
  });
}

function hintError(message: string, stateVersion: number): void {
  act(() => {
    mocks.socket.trigger(SocketEvents.HINT_ERROR, { message, stateVersion });
  });
}

/** A pending request by `requestedBy`, so the hint that follows has a requester. */
function hintPending(requestedBy: "user-1" | "user-2", stateVersion: number): void {
  act(() => {
    mocks.socket.trigger(SocketEvents.HINT_PENDING, {
      ...PENDING_HINT,
      requestedBy,
      displayName: requestedBy === "user-1" ? "Alice" : "Bob",
      hintsUsed: 0,
      hintLimit: 2,
      stateVersion,
    });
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

function problemPanel(): HTMLElement {
  return screen.getByTestId("problem-panel");
}

const LABEL = /^Hint \d+:?$/;

/** The hint labels in the Problem panel, in document order. */
function hintLabels(): string[] {
  return within(problemPanel())
    .queryAllByText(LABEL)
    .map((element) => (element.textContent ?? "").trim().replace(/:$/, ""));
}

/** Checks that the panel text shows each label followed by its hint, in order. */
function expectHintsInOrder(texts: string[]): void {
  const panelText = problemPanel().textContent ?? "";
  let cursor = 0;
  texts.forEach((text, index) => {
    const label = panelText.indexOf(`Hint ${index + 1}`, cursor);
    expect(label, `label "Hint ${index + 1}" after position ${cursor}`).toBeGreaterThanOrEqual(0);
    const body = panelText.indexOf(text, label);
    expect(body, `"${text}" under "Hint ${index + 1}"`).toBeGreaterThan(label);
    cursor = body + text.length;
  });
}

const LIVE_SELECTOR =
  '[aria-live="polite"], [aria-live="assertive"], [role="status"], [role="alert"], [role="log"]';

function liveRegions(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(LIVE_SELECTOR)).filter(
    (region) => region.getAttribute("aria-live") !== "off",
  );
}

/** Live regions (polite or assertive) whose text contains `text`. */
function regionsAnnouncing(text: string): HTMLElement[] {
  return liveRegions().filter((region) => (region.textContent ?? "").includes(text));
}

function isPolite(region: HTMLElement): boolean {
  const live = region.getAttribute("aria-live");
  if (live) return live === "polite";
  return region.getAttribute("role") === "status" || region.getAttribute("role") === "log";
}

/** True when the element or an ancestor is hidden from assistive technology. */
function hasHiddenAncestor(element: HTMLElement): boolean {
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    if (node.hidden || node.getAttribute("aria-hidden") === "true") return true;
    if (node.style.display === "none" || node.style.visibility === "hidden") return true;
    if (node.classList.contains("hidden") && !node.classList.contains("sr-only")) return true;
  }
  return false;
}

function noticeText(): string {
  return screen.queryByTestId("notice-stack")?.textContent ?? "";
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
// AC-M3b

describe("AC-M3b: delivered hints come back after a reload, a reconnect or a late join", () => {
  it("shows every delivered hint under its label after a reload", () => {
    renderSolver();
    joinRoom({ hintsUsed: 2, hintLimit: 3, hintTexts: [HINT_A, HINT_B] } as Partial<RoomState>);

    expect(hintLabels()).toEqual(["Hint 1", "Hint 2"]);
    expectHintsInOrder([HINT_A, HINT_B]);
    expect(problemPanel()).toHaveTextContent("Hints remaining: 1/3");
    expect(screen.getByTestId("request-hint-button")).toBeEnabled();
  });

  it("keeps Request Hint disabled when the reload shows that no hints are left", () => {
    renderSolver();
    joinRoom({ hintsUsed: 2, hintLimit: 2, hintTexts: [HINT_A, HINT_B] } as Partial<RoomState>);

    expectHintsInOrder([HINT_A, HINT_B]);
    expect(problemPanel()).toHaveTextContent("Hints remaining: 0/2");
    expect(screen.getByTestId("request-hint-button")).toBeDisabled();
  });

  it("announces nothing and shows no notice for hints in the join's room state (R-13, R-22)", () => {
    renderSolver();
    joinRoom({ hintsUsed: 2, hintLimit: 2, hintTexts: [HINT_A, HINT_B] } as Partial<RoomState>);

    expectHintsInOrder([HINT_A, HINT_B]);
    expect(regionsAnnouncing(HINT_A)).toEqual([]);
    expect(regionsAnnouncing(HINT_B)).toEqual([]);
    expect(noticeText()).not.toMatch(/hint/i);
  });

  it("shows the hints a reconnect brings, without moving the tab or announcing them (AC-M9b)", async () => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    const version = joinRoom();
    await user.click(getPanelTab("Code"));

    // The person missed 2 hints while offline; the reconnect's room state has them.
    roomSync(version, { hintsUsed: 2, hintLimit: 2, hintTexts: [HINT_A, HINT_B] });

    expect(selectedPanel()).toBe("Code");
    expectHintsInOrder([HINT_A, HINT_B]);
    expect(regionsAnnouncing(HINT_A)).toEqual([]);
    expect(regionsAnnouncing(HINT_B)).toEqual([]);
  });

  it("empties the list when room state for a newly picked problem has no hint texts", () => {
    renderSolver();
    const version = joinRoom({
      hintsUsed: 1,
      hintLimit: 2,
      hintTexts: [HINT_A],
    } as Partial<RoomState>);
    expectHintsInOrder([HINT_A]);

    act(() => {
      mocks.socket.trigger(
        SocketEvents.ROOM_SYNC,
        syncAt(version, {
          users: USERS,
          problemId: "p2",
          hintsUsed: 0,
          hintTexts: [],
        } as Partial<RoomState>),
      );
      mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, problemLoadedAt(version, "p2"));
    });

    expect(hintLabels()).toEqual([]);
    expect(problemPanel()).not.toHaveTextContent(HINT_A);
  });

  it("ignores hint texts that aren't a list of strings (R-1)", () => {
    renderSolver();
    joinRoom({
      hintsUsed: 1,
      hintLimit: 2,
      hintTexts: [42, { text: HINT_A }],
    } as unknown as Partial<RoomState>);

    expect(problemPanel()).not.toHaveTextContent("42");
    expect(problemPanel()).not.toHaveTextContent("[object Object]");
    // The valid part of the same room state still applies.
    expect(problemPanel()).toHaveTextContent("Hints remaining: 1/2");

    // A later valid list shows.
    roomSync(4, { hintsUsed: 1, hintLimit: 2, hintTexts: [HINT_A] });
    expectHintsInOrder([HINT_A]);
  });
});

// ---------------------------------------------------------------------------
// AC-M3c

describe("AC-M3c: every delivered hint shows in order under its label", () => {
  it("labels a live hint 'Hint 1'", () => {
    renderSolver();
    const version = joinRoom();

    hintDone(HINT_A, 1, version);

    expect(hintLabels()).toEqual(["Hint 1"]);
    expectHintsInOrder([HINT_A]);
  });

  it("adds a new hint under the earlier one, which stays", () => {
    renderSolver();
    const version = joinRoom();

    hintDone(HINT_A, 1, version);
    hintDone(HINT_B, 0, version + 1);

    expect(hintLabels()).toEqual(["Hint 1", "Hint 2"]);
    expectHintsInOrder([HINT_A, HINT_B]);
    expect(problemPanel()).toHaveTextContent("Hints remaining: 0/2");
  });

  it("adds a live hint under hints that came in room state", () => {
    renderSolver();
    const version = joinRoom({
      hintsUsed: 1,
      hintLimit: 2,
      hintTexts: [HINT_A],
    } as Partial<RoomState>);

    hintDone(HINT_B, 0, version);

    expect(hintLabels()).toEqual(["Hint 1", "Hint 2"]);
    expectHintsInOrder([HINT_A, HINT_B]);
  });

  it("doesn't add a hint twice when a newer room state already carries it", () => {
    renderSolver();
    const version = joinRoom();

    // The room state of the next commit arrives before the hint's own event.
    roomSync(version + 1, { hintsUsed: 1, hintLimit: 2, hintTexts: [HINT_A] });
    hintDone(HINT_A, 1, version);

    expect(hintLabels()).toEqual(["Hint 1"]);
    expectHintsInOrder([HINT_A]);
  });
});

// ---------------------------------------------------------------------------
// AC-XD2 and AC-XD3a

describe("AC-XD2: an AI hint after a delivered hint streams in its own block", () => {
  it("streams under the next label and leaves the earlier hint's text unchanged", () => {
    renderSolver();
    const version = joinRoom();
    hintDone(HINT_A, 1, version);

    hintChunk("Think about ");
    hintChunk("sorting first.");

    expect(hintLabels()).toEqual(["Hint 1", "Hint 2"]);
    // The earlier hint is a block of its own whose text is exactly the delivered hint.
    expect(within(problemPanel()).getByText(HINT_A)).toBeInTheDocument();
    expectHintsInOrder([HINT_A, "Think about sorting first."]);
  });

  it("doesn't add streamed text to hints that came in room state", () => {
    renderSolver();
    joinRoom({ hintsUsed: 1, hintLimit: 2, hintTexts: [HINT_A] } as Partial<RoomState>);

    hintChunk("Try two pointers.");

    expect(within(problemPanel()).getByText(HINT_A)).toBeInTheDocument();
    expectHintsInOrder([HINT_A, "Try two pointers."]);
  });

  it("shows the finished AI hint under its label once the stream ends", () => {
    renderSolver();
    const version = joinRoom();
    hintDone(HINT_A, 1, version);

    hintChunk("Try two ");
    hintChunk("pointers.");
    hintDone("Try two pointers.", 0, version + 1);

    expect(hintLabels()).toEqual(["Hint 1", "Hint 2"]);
    expectHintsInOrder([HINT_A, "Try two pointers."]);
    expect(problemPanel().textContent ?? "").not.toContain("Try two pointers.Try two pointers.");
  });
});

describe("AC-XD3a: a stream that ends with hint:error loses its streamed text", () => {
  it("removes the streamed text and keeps the delivered hints", () => {
    renderSolver();
    const version = joinRoom();
    hintDone(HINT_A, 1, version);

    hintChunk("The answer is to ");
    hintChunk("return nums");
    hintError("Generated hint was blocked by the output policy.", version + 1);

    expect(problemPanel()).not.toHaveTextContent("The answer is to");
    expect(problemPanel()).not.toHaveTextContent("return nums");
    expect(hintLabels()).toEqual(["Hint 1"]);
    expectHintsInOrder([HINT_A]);
  });

  it("removes the streamed text of a first hint, so no hint shows", () => {
    renderSolver();
    const version = joinRoom();

    hintChunk("Partial text");
    hintError("Failed to generate hint. Please try again.", version);

    expect(problemPanel()).not.toHaveTextContent("Partial text");
    expect(hintLabels()).toEqual([]);
  });

  it("starts the next stream without the failed stream's text", () => {
    renderSolver();
    const version = joinRoom();

    hintChunk("Blocked text");
    hintError("Generated hint was blocked by the output policy.", version);
    hintChunk("Fresh hint.");

    expect(problemPanel()).not.toHaveTextContent("Blocked text");
    expectHintsInOrder(["Fresh hint."]);
  });
});

// ---------------------------------------------------------------------------
// AC-M9a and AC-M9b

describe("AC-M9a: below 768 px a delivered hint brings the Problem tab forward", () => {
  it.each([
    ["the requester", "user-1"],
    ["the partner", "user-2"],
  ] as const)("moves %s from Code to Problem for a stored hint", async (_who, requestedBy) => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    const version = joinRoom();
    hintPending(requestedBy, version);
    await user.click(getPanelTab("Code"));
    expect(selectedPanel()).toBe("Code");

    hintDone(HINT_A, 1, version + 1);

    expect(selectedPanel()).toBe("Problem");
    expectHintsInOrder([HINT_A]);
  });

  it("moves from Results to Problem for a stored hint", async () => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    const version = joinRoom();
    await user.click(getPanelTab("Results"));

    hintDone(HINT_A, 1, version);

    expect(selectedPanel()).toBe("Problem");
  });

  it("moves for a stored hint whose newer room state arrived first", async () => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    const version = joinRoom();
    await user.click(getPanelTab("Code"));

    roomSync(version + 1, { hintsUsed: 1, hintLimit: 2, hintTexts: [HINT_A] });
    expect(selectedPanel()).toBe("Code");
    hintDone(HINT_A, 1, version);

    expect(selectedPanel()).toBe("Problem");
  });

  it("moves an AI hint at its first chunk and not again at its end", async () => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    const version = joinRoom();
    await user.click(getPanelTab("Code"));

    hintChunk("Try ");
    expect(selectedPanel()).toBe("Problem");
    await user.click(getPanelTab("Code"));
    hintChunk("a hash map.");
    hintDone("Try a hash map.", 1, version);

    expect(selectedPanel()).toBe("Code");
    expect(hintLabels()).toEqual(["Hint 1"]);
    expectHintsInOrder(["Try a hash map."]);
  });

  it("moves again for a second stored hint", async () => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    const version = joinRoom();
    await user.click(getPanelTab("Code"));
    hintDone(HINT_A, 1, version);
    expect(selectedPanel()).toBe("Problem");

    await user.click(getPanelTab("Code"));
    hintDone(HINT_B, 0, version + 1);

    expect(selectedPanel()).toBe("Problem");
  });
});

describe("AC-M9b: room state with more hints never moves the tab", () => {
  it("stays on Code when room state raises the hint count and adds hint texts", async () => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    const version = joinRoom();
    await user.click(getPanelTab("Code"));

    roomSync(version, { hintsUsed: 1, hintLimit: 2, hintTexts: [HINT_A] });
    roomSync(version + 1, { hintsUsed: 2, hintLimit: 2, hintTexts: [HINT_A, HINT_B] });

    expect(selectedPanel()).toBe("Code");
    expectHintsInOrder([HINT_A, HINT_B]);
  });

  it("stays on Results when a rejoin's room state carries hints", async () => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    joinRoom();
    await user.click(getPanelTab("Results"));

    act(() => {
      mocks.socket.trigger("disconnect", "transport close");
      mocks.socket.trigger("connect");
      mocks.socket.trigger(SocketEvents.USER_JOINED, joinedAt(10, true));
      mocks.socket.trigger(
        SocketEvents.ROOM_SYNC,
        syncAt(10, {
          users: USERS,
          problemId: "p1",
          hintsUsed: 1,
          hintTexts: [HINT_A],
        } as Partial<RoomState>),
      );
    });

    expect(selectedPanel()).toBe("Results");
    expectHintsInOrder([HINT_A]);
  });
});

// ---------------------------------------------------------------------------
// AC-M9c

describe("AC-M9c: a live hint:done is announced once with its label", () => {
  it.each([
    ["phone width on the Code tab", PHONE_WIDTH, "Code"],
    ["phone width on the Results tab", PHONE_WIDTH, "Results"],
    ["phone width on the Problem tab", PHONE_WIDTH, "Problem"],
    ["desktop width", DESKTOP_WIDTH, null],
  ] as const)("announces it at %s", async (_label, width, tab) => {
    const user = userEvent.setup();
    setViewportWidth(width);
    renderSolver();
    const version = joinRoom();
    if (tab) await user.click(getPanelTab(tab));
    const mountedBefore = new Set(liveRegions());

    hintDone(HINT_A, 1, version);

    const announcing = regionsAnnouncing(HINT_A);
    // Exactly 1 region reads the hint: the list of hints itself isn't a live region.
    expect(announcing).toHaveLength(1);
    const [region] = announcing as [HTMLElement];
    expect(isPolite(region), region.outerHTML).toBe(true);
    expect(region.textContent ?? "").toContain("Hint 1");
    expect(mountedBefore.has(region), "region mounted before the text arrived").toBe(true);
    expect(hasHiddenAncestor(region), "region hidden from assistive technology").toBe(false);
  });

  it("announces a second hint with its own label", () => {
    renderSolver();
    const version = joinRoom();
    hintDone(HINT_A, 1, version);

    hintDone(HINT_B, 0, version + 1);

    const announcing = regionsAnnouncing(HINT_B);
    expect(announcing).toHaveLength(1);
    expect(announcing[0]?.textContent ?? "").toContain("Hint 2");
  });

  it("announces the finished AI hint once, not its chunks", () => {
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    const version = joinRoom();

    hintChunk("Try two ");
    expect(regionsAnnouncing("Try two")).toEqual([]);
    hintChunk("pointers.");
    hintDone("Try two pointers.", 1, version);

    const announcing = regionsAnnouncing("Try two pointers.");
    expect(announcing).toHaveLength(1);
    expect(announcing[0]?.textContent ?? "").toContain("Hint 1");
  });

  it("doesn't announce hints that arrive in room state", () => {
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    const version = joinRoom();

    roomSync(version, { hintsUsed: 1, hintLimit: 2, hintTexts: [HINT_A] });

    expect(regionsAnnouncing(HINT_A)).toEqual([]);
    expectHintsInOrder([HINT_A]);
  });
});
