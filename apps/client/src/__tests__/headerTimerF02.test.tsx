// f02 (AC-M16a, M16b, L49, L51a, L51b, L53a, XF1b): the header End, the "Ended" label, the
// digit-only target and the target reached notice, at the room shell with a mocked room state.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InterviewTimer } from "../components/InterviewTimer.tsx";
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

function roomTree() {
  return (
    <MemoryRouter initialEntries={["/room/abc-xyz/session/solve"]}>
      <Routes>
        <Route path="/room/:roomCode/session" element={<RoomSessionPage />}>
          <Route path="solve" element={<div>Solver view</div>} />
        </Route>
      </Routes>
    </MemoryRouter>
  );
}

function renderRoom(state: Partial<ClientRoomState>, width = 1280) {
  setViewportWidth(width);
  mocks.room.state = { ...initialRoomState, roomCode: "abc-xyz", ...state };
  const view = render(roomTree());
  return {
    ...view,
    /** Replaces room state, as a reducer update would. */
    update(next: Partial<ClientRoomState>) {
      mocks.room.state = { ...mocks.room.state, ...next };
      view.rerender(roomTree());
    },
  };
}

function header() {
  return within(screen.getByTestId("room-header"));
}

beforeEach(() => {
  mocks.calls.length = 0;
  mocks.socket.connected = true;
  sessionStorage.setItem("displayName", "Ivy");
});

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

const ENDED_AT = "2026-12-12T10:30:00.000Z";
const ended: Partial<ClientRoomState> = {
  ...running,
  interviewEndedAt: ENDED_AT,
  interviewElapsedMs: 1_800_000,
  interviewTargetMinutes: 20,
};

describe("AC-M16a: the header's End confirm", () => {
  it("asks 'End the interview?' and says nothing about a scorecard", async () => {
    const user = userEvent.setup();
    renderRoom(running);

    await user.click(header().getByRole("button", { name: "End interview" }));

    const dialog = screen.getByTestId("confirm-dialog");
    expect(within(dialog).getByRole("heading")).toHaveTextContent(/^End the interview\?$/);
    expect(dialog).toHaveTextContent("The timer stops for both of you.");
    expect(within(dialog).getByRole("button", { name: "End interview" })).toBeInTheDocument();
  });
});

describe("AC-M16b: the 'Ended' label", () => {
  it.each([
    ["the interviewer at full width", "u1", 1280],
    ["the candidate at full width", "u2", 1280],
    ["the interviewer in the menu header", "u1", 375],
    ["the candidate in the menu header", "u2", 375],
  ])("shows next to the stopped timer for %s", (_label, currentUserId, width) => {
    renderRoom({ ...ended, currentUserId }, width);

    const label = header().getByTestId("interview-ended");
    expect(label).toHaveTextContent("Ended");
    expect(header().getByRole("timer")).toHaveTextContent("30:00");
  });

  it.each([
    ["before the first pick", { interviewStartedAt: null, interviewElapsedMs: 0 }],
    ["while the timer runs", {}],
  ])("doesn't show %s", (_label, overrides: Partial<ClientRoomState>) => {
    renderRoom({ ...running, ...overrides });

    expect(header().queryByText("Ended")).toBeNull();
  });

  it("hides the target text visually below 640 px after the end, for screen readers to read", () => {
    renderRoom(ended, 375);

    const target = header().getByTestId("interview-target");
    expect(target).toHaveClass("max-sm:sr-only");
    expect(target).toHaveTextContent("/ 20 min");
  });

  it("keeps the target text visible below 640 px while the timer runs", () => {
    renderRoom({ ...running, interviewTargetMinutes: 20 }, 375);

    expect(header().getByTestId("interview-target")).not.toHaveClass("max-sm:sr-only");
  });
});

describe("AC-L53a: focus after End from the header button", () => {
  it("moves to the 'Ended' label when the end arrives", async () => {
    const user = userEvent.setup();
    const room = renderRoom(running);

    await user.click(header().getByRole("button", { name: "End interview" }));
    await user.click(
      within(screen.getByTestId("confirm-dialog")).getByRole("button", { name: "End interview" }),
    );
    expect(header().getByRole("button", { name: "End interview" })).toHaveFocus();

    room.update({ interviewEndedAt: ENDED_AT, interviewElapsedMs: 1_800_000 });

    expect(header().getByTestId("interview-ended")).toHaveFocus();
  });

  it("leaves focus alone when the partner ends the interview", async () => {
    const user = userEvent.setup();
    const room = renderRoom(running);
    await user.click(header().getByRole("button", { name: "Share room abc-xyz" }));
    await user.keyboard("{Escape}");
    const focused = document.activeElement;

    room.update({ interviewEndedAt: ENDED_AT, interviewElapsedMs: 1_800_000 });

    expect(document.activeElement).toBe(focused);
    expect(header().getByTestId("interview-ended")).not.toHaveFocus();
  });
});

describe("AC-XF1b: no header End while the next AI session starts", () => {
  const wrapped: Partial<ClientRoomState> = {
    ...running,
    interviewerEnabled: true,
    interviewerPhase: "wrapped",
  };

  it("isn't offered while room state says the next session is open and the AI tab is wrapped", () => {
    renderRoom({ ...wrapped, isAiSessionOpenInSync: true });

    expect(header().queryByRole("button", { name: "End interview" })).toBeNull();
  });

  it("isn't in the phone menu either", async () => {
    const user = userEvent.setup();
    renderRoom({ ...wrapped, isAiSessionOpenInSync: true }, 375);

    await user.click(header().getByRole("button", { name: /menu/i }));

    expect(screen.queryByRole("menuitem", { name: "End interview" })).toBeNull();
  });

  it("comes back once a later room state says the session ended (AC-XF1a)", () => {
    const room = renderRoom({ ...wrapped, isAiSessionOpenInSync: true });

    room.update({ isAiSessionOpenInSync: false });

    expect(header().getByRole("button", { name: "End interview" })).toBeInTheDocument();
  });

  it("comes back when the AI is turned off", () => {
    const room = renderRoom({ ...wrapped, isAiSessionOpenInSync: true });

    room.update({ interviewerEnabled: false });

    expect(header().getByRole("button", { name: "End interview" })).toBeInTheDocument();
  });
});

describe("AC-L49: the target accepts digits only", () => {
  function renderTimer() {
    const onSetTarget = vi.fn();
    render(
      <InterviewTimer
        interviewStartedAt="2026-12-12T10:00:00.000Z"
        interviewEndedAt={null}
        interviewElapsedMs={0}
        interviewTargetMinutes={null}
        canSetTarget
        onSetTarget={onSetTarget}
      />,
    );
    return onSetTarget;
  }

  it.each(["7.5", "1e1", "+10", "4", "181", ""])("refuses %j and sends nothing", async (typed) => {
    const user = userEvent.setup();
    const onSetTarget = renderTimer();

    await user.click(screen.getByRole("button", { name: "Add interview target" }));
    // Set the raw text, as a browser keeps it; user-event drops "e" and "+" from a number field.
    fireEvent.change(screen.getByRole("spinbutton", { name: /target minutes/i }), {
      target: { value: typed },
    });
    await user.click(screen.getByRole("button", { name: "Set" }));

    expect(onSetTarget).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a whole number from 5 to 180.");
  });

  it("sends 10 for '10'", async () => {
    const user = userEvent.setup();
    const onSetTarget = renderTimer();

    await user.click(screen.getByRole("button", { name: "Add interview target" }));
    await user.type(screen.getByRole("spinbutton", { name: /target minutes/i }), "10");
    await user.click(screen.getByRole("button", { name: "Set" }));

    expect(onSetTarget).toHaveBeenCalledWith(10);
  });
});

describe("AC-L51a and AC-L51b: the target is reached", () => {
  const NOTICE = "Target time reached (5 min)";
  const nearTarget: Partial<ClientRoomState> = {
    ...running,
    interviewTargetMinutes: 5,
    interviewElapsedMs: 5 * 60_000 - 2_000,
  };

  beforeEach(() => {
    vi.useFakeTimers({
      shouldAdvanceTime: false,
      toFake: ["setInterval", "clearInterval", "Date"],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function tick(ms: number) {
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  }

  function noticeCount() {
    return screen.queryAllByText(NOTICE).length;
  }

  it("notifies once when the running timer ticks past the target", () => {
    renderRoom(nearTarget);
    expect(noticeCount()).toBe(0);

    tick(3_000);
    expect(noticeCount()).toBe(1);
    tick(5_000);
    expect(noticeCount()).toBe(1);
  });

  it("adds the target to the timer's label once it's past", () => {
    renderRoom(nearTarget);
    expect(header().getByRole("timer")).not.toHaveAccessibleName(/past the/);

    tick(3_000);

    expect(header().getByRole("timer")).toHaveAccessibleName(
      "Interview time 5:01, past the 5 min target",
    );
  });

  it("doesn't notify for a page that loads past the target", () => {
    renderRoom({ ...nearTarget, interviewElapsedMs: 6 * 60_000 });

    tick(3_000);

    expect(noticeCount()).toBe(0);
  });

  it("doesn't notify when a room state moves the time past the target", () => {
    const room = renderRoom(nearTarget);

    room.update({ interviewElapsedMs: 6 * 60_000 });
    tick(3_000);

    expect(noticeCount()).toBe(0);
  });

  it("doesn't notify for a new target below the time so far", () => {
    const room = renderRoom({
      ...nearTarget,
      interviewTargetMinutes: 10,
      interviewElapsedMs: 6 * 60_000,
    });

    room.update({ interviewTargetMinutes: 5 });
    tick(3_000);

    expect(noticeCount()).toBe(0);
  });

  it("notifies again for a later, higher target", () => {
    const room = renderRoom(nearTarget);
    tick(3_000);
    expect(noticeCount()).toBe(1);

    room.update({ interviewTargetMinutes: 6 });
    tick(60_000);

    expect(screen.getAllByText("Target time reached (6 min)")).toHaveLength(1);
  });

  it("never notifies for a stopped timer", () => {
    renderRoom({ ...nearTarget, interviewEndedAt: ENDED_AT });

    tick(10_000);

    expect(noticeCount()).toBe(0);
  });
});
