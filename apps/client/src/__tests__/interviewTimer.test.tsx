// Acceptance tests for t13-timer: AC-F12 (client half), R-3 and R-4.
// The header is tested through the room shell (RoomSessionPage) with mocked room
// and socket hooks, like roomNav.test.tsx. The timer reads the server's measured
// elapsed time from room state and counts up from the moment that state arrived.
//
// Boundary assumptions, kept loose on purpose:
// - The elapsed time shows in the header as "M:SS" (or "M min S s").
// - The target shows in the header as "<n> min" (or "<n>:00").
// - The interviewer sets the target through a header control named /target/i. It is
//   either the number input itself, or a button that reveals a number or text input
//   named /target|minutes/i. Enter (or a Set/Save/Apply button) commits the value.

import { type PublicProblem, SocketEvents } from "@codeshare/shared";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ClientRoomState, initialRoomState } from "../reducers/roomReducer.ts";

// ---------------------------------------------------------------------------
// Mocks

const mocks = vi.hoisted(() => {
  const calls: { event: string; args: unknown[] }[] = [];
  const ackLast = (args: unknown[], reply: unknown[]) => {
    const last = args[args.length - 1];
    if (typeof last === "function") (last as (...a: unknown[]) => void)(...reply);
  };
  const socket = {
    id: "socket-1",
    connected: true,
    emit: (event: string, ...args: unknown[]) => {
      calls.push({ event, args });
      ackLast(args, [{ ok: true }]);
      return socket;
    },
    emitWithAck: async (event: string, ...args: unknown[]) => {
      calls.push({ event, args });
      return { ok: true };
    },
    timeout: (_ms: number) => ({
      emit: (event: string, ...args: unknown[]) => {
        calls.push({ event, args });
        ackLast(args, [null, { ok: true }]);
        return socket;
      },
      emitWithAck: async (event: string, ...args: unknown[]) => {
        calls.push({ event, args });
        return { ok: true };
      },
    }),
    on: () => socket,
    off: () => socket,
    disconnect: () => socket,
    close: () => socket,
  };
  return {
    calls,
    room: { state: null as unknown as ClientRoomState, dispatch: () => {} },
    socket: { socket, connected: true, connectionError: null as string | null },
    passThrough: ({ children }: { children: ReactNode }) => children,
  };
});

vi.mock("../hooks/useRoom.ts", () => ({ useRoom: () => mocks.room }));
vi.mock("../hooks/useSocket.ts", () => ({ useSocket: () => mocks.socket }));
vi.mock("../providers/SocketProvider.tsx", () => ({
  SocketProvider: mocks.passThrough,
  useSocketContext: () => mocks.socket,
}));
vi.mock("../providers/RoomProvider.tsx", () => ({ RoomProvider: mocks.passThrough }));
vi.mock("../providers/YjsProvider.tsx", () => ({ YjsProvider: mocks.passThrough }));

import { RoomSessionPage } from "../pages/RoomSessionPage.tsx";

// ---------------------------------------------------------------------------
// matchMedia mock for width queries.

const PHONE_WIDTH = 375;
const DESKTOP_WIDTH = 1280;

function evaluateQuery(query: string, width: number): boolean {
  return query.split(",").some((part) =>
    part
      .trim()
      .toLowerCase()
      .split(/\s+and\s+/)
      .every((condition) => {
        const c = condition.trim();
        if (c === "" || c === "screen" || c === "all" || c === "only screen") return true;
        const m = /^\((min|max)-width\s*:\s*([\d.]+)(px|em|rem)\)$/.exec(c);
        if (m) {
          const px = Number(m[2]) * (m[3] === "px" ? 1 : 16);
          return m[1] === "min" ? width >= px : width <= px;
        }
        const range = /^\(width\s*(<=|>=|<|>)\s*([\d.]+)(px|em|rem)\)$/.exec(c);
        if (range) {
          const px = Number(range[2]) * (range[3] === "px" ? 1 : 16);
          if (range[1] === "<") return width < px;
          if (range[1] === "<=") return width <= px;
          if (range[1] === ">") return width > px;
          return width >= px;
        }
        return false;
      }),
  );
}

function setViewportWidth(width: number): void {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: evaluateQuery(query, width),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    })),
  );
}

// ---------------------------------------------------------------------------
// Helpers

const INTERVIEW_USERS = [
  { id: "u1", displayName: "Ivy", role: "interviewer", connected: true },
  { id: "u2", displayName: "Cal", role: "candidate", connected: true },
] as ClientRoomState["users"];

const PEER_USERS = [
  { id: "u1", displayName: "Alice", role: "peer", connected: true },
  { id: "u2", displayName: "Bob", role: "peer", connected: true },
] as ClientRoomState["users"];

const PROBLEM = {
  id: "p1",
  slug: "two-sum",
  title: "Two Sum",
  difficulty: "easy",
  category: "Arrays & Hashing",
  description: "Find two numbers.",
  constraints: [],
  hasSolution: false,
  timeLimitMs: 2000,
  source: "seed",
  sourceUrl: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
} as unknown as PublicProblem;

const STARTED_AT = "2026-12-12T10:00:00.000Z";
const ENDED_AT = "2026-12-12T10:30:00.000Z";

const runningInterview: Partial<ClientRoomState> = {
  mode: "interview",
  users: INTERVIEW_USERS,
  problemId: PROBLEM.id,
  currentProblem: PROBLEM,
  interviewStartedAt: STARTED_AT,
  interviewEndedAt: null,
  interviewTargetMinutes: null,
  interviewElapsedMs: 252_000, // 4:12
};

function buildState(state: Partial<ClientRoomState>): ClientRoomState {
  return {
    ...initialRoomState,
    roomCode: "abc-xyz",
    users: INTERVIEW_USERS,
    currentUserId: "u1",
    ...state,
  };
}

function tree() {
  return (
    <MemoryRouter initialEntries={["/room/abc-xyz/session/solve"]}>
      <Routes>
        <Route path="/" element={<div>Home</div>} />
        <Route path="/room/:roomCode/session" element={<RoomSessionPage />}>
          <Route index element={<div data-testid="problems-view">Problems view</div>} />
          <Route path="solve" element={<div data-testid="solver-view">Solver view</div>} />
        </Route>
      </Routes>
    </MemoryRouter>
  );
}

function renderRoom(state: Partial<ClientRoomState>, { width = DESKTOP_WIDTH } = {}) {
  setViewportWidth(width);
  mocks.room.state = buildState(state);
  const result = render(tree());
  return {
    ...result,
    /** Simulates a new room state arriving from the server. */
    sync(next: Partial<ClientRoomState>) {
      mocks.room.state = buildState(next);
      result.rerender(tree());
    },
  };
}

function header(): HTMLElement {
  return screen.getByTestId("room-header");
}

function headerText(): string {
  return (header().textContent ?? "").replace(/\s+/g, " ");
}

/** "M:SS" or "M min S s" for the given whole seconds, not part of a longer number. */
function elapsedPattern(totalSeconds: number): RegExp {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const ss = String(seconds).padStart(2, "0");
  return new RegExp(
    `(^|[^\\d:])0?${minutes}:${ss}(?![\\d:])|(^|\\D)${minutes} min ${seconds} s\\b`,
  );
}

function expectElapsed(totalSeconds: number): void {
  expect(headerText()).toMatch(elapsedPattern(totalSeconds));
}

function expectNotElapsed(totalSeconds: number): void {
  expect(headerText()).not.toMatch(elapsedPattern(totalSeconds));
}

function targetPattern(minutes: number): RegExp {
  return new RegExp(`(^|\\D)${minutes}\\s*min(?!\\s*\\d)|(^|[^\\d:])${minutes}:00(?![\\d:])`, "i");
}

function useFakeClock(now: string | number): void {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "Date",
      "performance",
      "requestAnimationFrame",
      "cancelAnimationFrame",
    ],
  });
  vi.setSystemTime(new Date(now));
}

function advance(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

const TARGET_ROLES = ["button", "spinbutton", "textbox"] as const;

/** The interviewer's target control in the header, or null. */
function queryTargetControl(): HTMLElement | null {
  for (const role of TARGET_ROLES) {
    const found = within(header()).queryAllByRole(role, { name: /target/i });
    if (found.length > 0) return found[0] as HTMLElement;
  }
  return null;
}

function queryTargetInput(): HTMLElement | null {
  for (const role of ["spinbutton", "textbox"] as const) {
    const found = screen.queryAllByRole(role, { name: /target|minutes/i });
    if (found.length > 0) return found[0] as HTMLElement;
  }
  return null;
}

async function setTarget(user: ReturnType<typeof userEvent.setup>, minutes: number) {
  const control = queryTargetControl();
  expect(control).not.toBeNull();
  let input = control?.tagName === "INPUT" ? control : null;
  if (!input) {
    await user.click(control as HTMLElement);
    input = queryTargetInput();
  }
  expect(input).not.toBeNull();
  await user.clear(input as HTMLElement);
  await user.type(input as HTMLElement, String(minutes));
  const commit = screen.queryByRole("button", { name: /^(set|save|apply|ok)\b/i });
  if (commit) await user.click(commit);
  else await user.keyboard("{Enter}");
}

function targetCalls() {
  return mocks.calls.filter((call) => call.event === SocketEvents.INTERVIEW_TARGET_SET);
}

beforeEach(() => {
  sessionStorage.setItem("displayName", "Ivy");
  mocks.calls.length = 0;
  mocks.socket.connected = true;
  mocks.socket.connectionError = null;
});

afterEach(() => {
  vi.useRealTimers();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// AC-F12: the elapsed timer

describe("AC-F12: shared elapsed timer in the header", () => {
  it("shows the server's elapsed time in an interview room's header", () => {
    useFakeClock(Date.parse(STARTED_AT) + 252_000);
    renderRoom(runningInterview);

    expectElapsed(252);
  });

  it("counts up from the elapsed time and the moment the state arrived", () => {
    useFakeClock(Date.parse(STARTED_AT) + 252_000);
    renderRoom(runningInterview);

    advance(3_000);
    expectElapsed(255);

    advance(60_000);
    expectElapsed(315);
  });

  it("uses the server's elapsed time, not the local clock, when the clock is wrong", () => {
    // The local clock is hours ahead of the server.
    useFakeClock("2026-12-12T15:47:00.000Z");
    renderRoom(runningInterview);

    expectElapsed(252);
    advance(2_000);
    expectElapsed(254);
  });

  it("also ignores a local clock that is behind the server", () => {
    useFakeClock("2026-12-11T09:00:00.000Z");
    renderRoom(runningInterview);

    expectElapsed(252);
  });

  it("shows the candidate the same time from room state, as a late joiner or after a reload", () => {
    useFakeClock("2026-12-12T11:00:00.000Z");
    renderRoom({ ...runningInterview, currentUserId: "u2", interviewElapsedMs: 600_000 });

    expectElapsed(600);
  });

  it("re-bases on the elapsed time of each new room state", () => {
    useFakeClock(Date.parse(STARTED_AT) + 252_000);
    const room = renderRoom(runningInterview);
    advance(5_000);
    expectElapsed(257);

    room.sync({ ...runningInterview, interviewElapsedMs: 900_000 });

    expectElapsed(900);
    advance(1_000);
    expectElapsed(901);
  });

  it("keeps running across a later problem pick", () => {
    useFakeClock(Date.parse(STARTED_AT) + 252_000);
    const room = renderRoom(runningInterview);
    advance(10_000);

    // A second pick leaves the start in place; the server's elapsed time keeps growing.
    room.sync({
      ...runningInterview,
      problemId: "p2",
      currentProblem: { ...PROBLEM, id: "p2", title: "Contains Duplicate" } as PublicProblem,
      interviewElapsedMs: 262_000,
    });

    expectElapsed(262);
    advance(1_000);
    expectElapsed(263);
  });

  it("stops at the server's elapsed time once the interview has ended", () => {
    useFakeClock("2026-12-12T12:00:00.000Z");
    renderRoom({ ...runningInterview, interviewEndedAt: ENDED_AT, interviewElapsedMs: 1_800_000 });

    expectElapsed(1800);
    advance(5_000);
    expectElapsed(1800);
    expectNotElapsed(1805);
  });

  it("stops counting when a state with the end arrives", () => {
    useFakeClock(Date.parse(STARTED_AT) + 252_000);
    const room = renderRoom(runningInterview);
    advance(3_000);

    room.sync({ ...runningInterview, interviewEndedAt: ENDED_AT, interviewElapsedMs: 255_000 });
    advance(10_000);

    expectElapsed(255);
    expectNotElapsed(265);
  });

  it("doesn't count before the first problem pick, and starts with it", () => {
    useFakeClock("2026-12-12T10:00:00.000Z");
    const room = renderRoom({
      ...runningInterview,
      problemId: null,
      currentProblem: null,
      interviewStartedAt: null,
      interviewElapsedMs: 0,
    });

    advance(5_000);
    expectNotElapsed(5);

    room.sync({ ...runningInterview, interviewElapsedMs: 0 });
    advance(5_000);
    expectElapsed(5);
  });

  it("shows the timer in an interview room but not in a Collaboration room", () => {
    useFakeClock("2026-12-12T10:04:12.000Z");
    const room = renderRoom(runningInterview);
    expectElapsed(252);
    room.unmount();

    renderRoom({
      ...runningInterview,
      mode: "collaboration",
      users: PEER_USERS,
    });

    expectNotElapsed(252);
    expect(headerText()).not.toMatch(/\d+:\d{2}/);
  });

  it("keeps the timer in the header at phone width", () => {
    useFakeClock(Date.parse(STARTED_AT) + 252_000);
    renderRoom(runningInterview, { width: PHONE_WIDTH });

    expectElapsed(252);
  });

  it("treats a room state from an older server, without timer fields, as not started", () => {
    useFakeClock("2026-12-12T10:00:00.000Z");
    const legacy: Partial<ClientRoomState> = { ...runningInterview };
    delete legacy.interviewStartedAt;
    delete legacy.interviewEndedAt;
    delete legacy.interviewTargetMinutes;
    delete legacy.interviewElapsedMs;
    const room = renderRoom(legacy);

    advance(5_000);
    expectNotElapsed(5);

    room.sync(runningInterview);
    expectElapsed(252);
  });
});

// ---------------------------------------------------------------------------
// AC-F12: the target

describe("AC-F12: the interview target", () => {
  it("shows the target to the interviewer", () => {
    renderRoom({ ...runningInterview, interviewTargetMinutes: 45 });

    expect(headerText()).toMatch(targetPattern(45));
  });

  it("shows the same target to the candidate", () => {
    renderRoom({ ...runningInterview, currentUserId: "u2", interviewTargetMinutes: 45 });

    expect(headerText()).toMatch(targetPattern(45));
  });

  it("shows a target from room state that changed after the page loaded", () => {
    const room = renderRoom({ ...runningInterview, currentUserId: "u2" });
    expect(headerText()).not.toMatch(targetPattern(30));

    room.sync({ ...runningInterview, currentUserId: "u2", interviewTargetMinutes: 30 });

    expect(headerText()).toMatch(targetPattern(30));
  });

  it("lets the interviewer set a target, sent to the server as whole minutes", async () => {
    const user = userEvent.setup();
    renderRoom(runningInterview);

    await setTarget(user, 30);

    expect(targetCalls()).toHaveLength(1);
    expect(targetCalls()[0]?.args[0]).toEqual({ minutes: 30 });
  });

  it.each([5, 180])("accepts the boundary target of %i minutes", async (minutes) => {
    const user = userEvent.setup();
    renderRoom(runningInterview);

    await setTarget(user, minutes);

    expect(targetCalls()).toHaveLength(1);
    expect(targetCalls()[0]?.args[0]).toEqual({ minutes });
  });

  it("leaves the shown target to room state, so it only changes when the server confirms", async () => {
    const user = userEvent.setup();
    renderRoom({ ...runningInterview, interviewTargetMinutes: 45 });

    await setTarget(user, 30);

    // R-3/R-1: the server is the source of the target. Until a state arrives, 45 stays.
    expect(targetCalls()).toHaveLength(1);
    expect(headerText()).toMatch(targetPattern(45));
  });

  it.each([
    ["under 5 minutes", 4],
    ["over 180 minutes", 181],
    ["zero", 0],
  ])("doesn't send a target %s", async (_label, minutes) => {
    const user = userEvent.setup();
    renderRoom(runningInterview);

    await setTarget(user, minutes);

    expect(targetCalls()).toHaveLength(0);
  });

  it("doesn't offer the candidate a target control", () => {
    renderRoom({ ...runningInterview, currentUserId: "u2", interviewTargetMinutes: 45 });

    expect(headerText()).toMatch(targetPattern(45));

    expect(queryTargetControl()).toBeNull();
    expect(within(header()).queryAllByRole("spinbutton")).toHaveLength(0);
  });

  it("removes the target control once the interview has ended", () => {
    const room = renderRoom(runningInterview);
    expect(queryTargetControl()).not.toBeNull();

    room.sync({ ...runningInterview, interviewEndedAt: ENDED_AT, interviewElapsedMs: 1_800_000 });

    expect(queryTargetControl()).toBeNull();
    expect(within(header()).queryAllByRole("spinbutton")).toHaveLength(0);
  });

  it("still shows the target after the interview has ended", () => {
    renderRoom({
      ...runningInterview,
      currentUserId: "u2",
      interviewEndedAt: ENDED_AT,
      interviewTargetMinutes: 45,
      interviewElapsedMs: 1_800_000,
    });

    expect(headerText()).toMatch(targetPattern(45));
  });

  it("offers the target control in an interview room, not in a Collaboration room", () => {
    const room = renderRoom(runningInterview);
    expect(queryTargetControl()).not.toBeNull();
    room.unmount();

    renderRoom({ ...runningInterview, mode: "collaboration", users: PEER_USERS });

    expect(queryTargetControl()).toBeNull();
  });

  it("lets the interviewer set a target before the first problem pick", async () => {
    const user = userEvent.setup();
    renderRoom({
      ...runningInterview,
      problemId: null,
      currentProblem: null,
      interviewStartedAt: null,
      interviewElapsedMs: 0,
    });

    await setTarget(user, 60);

    expect(targetCalls()).toHaveLength(1);
    expect(targetCalls()[0]?.args[0]).toEqual({ minutes: 60 });
  });
});
