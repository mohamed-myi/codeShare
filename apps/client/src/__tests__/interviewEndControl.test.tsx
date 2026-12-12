// t13-timer fix round: End interview with the AI interviewer off (AC-F12, AC-F42), and the
// client validating the timer fields from room state (R-1).
import { SocketEvents } from "@codeshare/shared";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InterviewTimer } from "../components/InterviewTimer.tsx";
import { parseInterviewTimerState } from "../hooks/useInterviewTimer.ts";
import { type ClientRoomState, initialRoomState } from "../reducers/roomReducer.ts";

const mocks = vi.hoisted(() => {
  const calls: { event: string; args: unknown[] }[] = [];
  const socket = {
    id: "socket-1",
    connected: true,
    emit: (event: string, ...args: unknown[]) => {
      calls.push({ event, args });
      return socket;
    },
    on: () => socket,
    off: () => socket,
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

function setViewportWidth(width: number): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => {
      const max = /max-width:\s*(\d+)px/.exec(query);
      return {
        matches: max ? width <= Number(max[1]) : false,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(() => false),
      };
    }),
  );
}

const USERS = [
  { id: "u1", displayName: "Ivy", role: "interviewer", connected: true },
  { id: "u2", displayName: "Cal", role: "candidate", connected: true },
] as ClientRoomState["users"];

const running: Partial<ClientRoomState> = {
  mode: "interview",
  users: USERS,
  currentUserId: "u1",
  interviewStartedAt: "2026-12-12T10:00:00.000Z",
  interviewEndedAt: null,
  interviewTargetMinutes: null,
  interviewElapsedMs: 60_000,
  interviewerEnabled: false,
};

function renderRoom(state: Partial<ClientRoomState>, width = 1280) {
  setViewportWidth(width);
  mocks.room.state = { ...initialRoomState, roomCode: "abc-xyz", ...state };
  return render(
    <MemoryRouter initialEntries={["/room/abc-xyz/session/solve"]}>
      <Routes>
        <Route path="/room/:roomCode/session" element={<RoomSessionPage />}>
          <Route path="solve" element={<div>Solver view</div>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

function header() {
  return within(screen.getByTestId("room-header"));
}

function endEvents() {
  return mocks.calls.filter((call) => call.event === SocketEvents.INTERVIEWER_END);
}

beforeEach(() => {
  mocks.calls.length = 0;
  sessionStorage.setItem("displayName", "Ivy");
});

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe("End interview with the AI interviewer off", () => {
  it("asks first, then sends INTERVIEWER_END", async () => {
    const user = userEvent.setup();
    renderRoom(running);

    await user.click(header().getByRole("button", { name: "End interview" }));
    const dialog = screen.getByTestId("confirm-dialog");
    expect(dialog).toHaveTextContent("End the interview and create the scorecard?");
    expect(endEvents()).toHaveLength(0);

    await user.click(within(dialog).getByRole("button", { name: "End interview" }));
    expect(endEvents()).toHaveLength(1);
  });

  it("sends nothing when the confirmation is cancelled", async () => {
    const user = userEvent.setup();
    renderRoom(running);

    await user.click(header().getByRole("button", { name: "End interview" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(endEvents()).toHaveLength(0);
  });

  it("sits in the header menu at phone width", async () => {
    const user = userEvent.setup();
    renderRoom(running, 375);

    expect(header().queryByRole("button", { name: "End interview" })).toBeNull();
    await user.click(header().getByRole("button", { name: /menu/i }));
    await user.click(screen.getByRole("menuitem", { name: "End interview" }));
    await user.click(
      within(screen.getByTestId("confirm-dialog")).getByRole("button", { name: "End interview" }),
    );

    expect(endEvents()).toHaveLength(1);
  });

  it.each([
    ["the candidate", { currentUserId: "u2" }],
    ["before the first pick", { interviewStartedAt: null, interviewElapsedMs: 0 }],
    [
      "after the end",
      { interviewEndedAt: "2026-12-12T10:30:00.000Z", interviewElapsedMs: 1_800_000 },
    ],
    ["the AI interviewer on, whose panel has its own End", { interviewerEnabled: true }],
  ])("is not offered to %s", (_label, overrides: Partial<ClientRoomState>) => {
    renderRoom({ ...running, ...overrides });

    expect(header().queryByRole("button", { name: "End interview" })).toBeNull();
  });
});

describe("parseInterviewTimerState", () => {
  it("keeps valid fields, and accepts a state without them from an older server", () => {
    expect(
      parseInterviewTimerState({
        interviewStartedAt: "2026-12-12T10:00:00.000Z",
        interviewEndedAt: null,
        interviewElapsedMs: 5_000,
        interviewTargetMinutes: 30,
      }),
    ).toEqual({
      interviewStartedAt: "2026-12-12T10:00:00.000Z",
      interviewEndedAt: null,
      interviewElapsedMs: 5_000,
      interviewTargetMinutes: 30,
    });
    expect(parseInterviewTimerState({})).toEqual({
      interviewStartedAt: null,
      interviewEndedAt: null,
      interviewElapsedMs: 0,
      interviewTargetMinutes: null,
    });
  });

  it.each([
    ["a string elapsed time", { interviewElapsedMs: "60000" }],
    ["a NaN elapsed time", { interviewElapsedMs: Number.NaN }],
    ["a non-ISO start", { interviewStartedAt: "yesterday" }],
    ["an out-of-range target", { interviewTargetMinutes: 500 }],
    ["a fractional target", { interviewTargetMinutes: 12.5 }],
  ])("treats %s as not started with no target", (_label, bad: Record<string, unknown>) => {
    expect(
      parseInterviewTimerState({
        interviewStartedAt: "2026-12-12T10:00:00.000Z",
        interviewEndedAt: null,
        interviewElapsedMs: 5_000,
        interviewTargetMinutes: 30,
        ...bad,
      }),
    ).toEqual({
      interviewStartedAt: null,
      interviewEndedAt: null,
      interviewElapsedMs: 0,
      interviewTargetMinutes: null,
    });
  });
});

describe("InterviewTimer with invalid room state", () => {
  it("shows no NaN time and no target", () => {
    render(
      <InterviewTimer
        interviewStartedAt="2026-12-12T10:00:00.000Z"
        interviewEndedAt={null}
        interviewElapsedMs={Number.NaN}
        interviewTargetMinutes={30}
        canSetTarget={false}
        onSetTarget={vi.fn()}
      />,
    );

    expect(screen.queryByTestId("interview-timer")).toBeNull();
    expect(document.body.textContent).not.toMatch(/NaN/);
  });
});
