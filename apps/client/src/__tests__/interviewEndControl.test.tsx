// t13-timer fix round: End interview with the AI interviewer off (AC-F12, AC-F42), and the
// client validating the timer fields from room state (R-1).
import { SocketEvents } from "@codeshare/shared";
import { fireEvent, render, screen, within } from "@testing-library/react";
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

function endEvents() {
  return mocks.calls.filter((call) => call.event === SocketEvents.INTERVIEWER_END);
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

describe("End interview with the AI interviewer off", () => {
  it("asks first, then sends INTERVIEWER_END", async () => {
    const user = userEvent.setup();
    renderRoom(running);

    await user.click(header().getByRole("button", { name: "End interview" }));
    const dialog = screen.getByTestId("confirm-dialog");
    expect(dialog).toHaveTextContent("End the interview?");
    expect(dialog).not.toHaveTextContent("scorecard");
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

describe("End interview after the AI session wraps", () => {
  const wrapped: Partial<ClientRoomState> = {
    ...running,
    interviewerEnabled: true,
    interviewerPhase: "wrapped",
  };

  it("is offered in the header, since the AI panel hides its own End", async () => {
    const user = userEvent.setup();
    renderRoom(wrapped);

    await user.click(header().getByRole("button", { name: "End interview" }));
    await user.click(
      within(screen.getByTestId("confirm-dialog")).getByRole("button", { name: "End interview" }),
    );

    expect(endEvents()).toHaveLength(1);
  });

  it("is not offered while the AI session is still running", () => {
    renderRoom({ ...wrapped, interviewerPhase: "awaiting_approach" });

    expect(header().queryByRole("button", { name: "End interview" })).toBeNull();
  });
});

describe("End interview while disconnected", () => {
  it("is left out of the phone menu", async () => {
    const user = userEvent.setup();
    mocks.socket.connected = false;
    renderRoom(running, 375);

    await user.click(header().getByRole("button", { name: /menu/i }));

    expect(screen.queryByRole("menuitem", { name: "End interview" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Leave room" })).toBeInTheDocument();
  });
});

describe("A refused End from the header", () => {
  async function endFromHeader(user: ReturnType<typeof userEvent.setup>) {
    await user.click(header().getByRole("button", { name: "End interview" }));
    await user.click(
      within(screen.getByTestId("confirm-dialog")).getByRole("button", { name: "End interview" }),
    );
  }

  it("shows the server's error as a notice, outside the AI tab", async () => {
    const user = userEvent.setup();
    const room = renderRoom(running);

    await endFromHeader(user);
    room.update({ interviewerError: "Too many requests. Try again shortly." });

    expect(screen.getByTestId("header-end-error")).toHaveTextContent(
      "Too many requests. Try again shortly.",
    );
  });

  it("shows no notice for an interviewer error without a header End", () => {
    const room = renderRoom(running);

    room.update({ interviewerError: "Something else failed." });

    expect(screen.queryByTestId("header-end-error")).toBeNull();
  });

  it("clears the notice once the interview ends", async () => {
    const user = userEvent.setup();
    const room = renderRoom(running);

    await endFromHeader(user);
    room.update({ interviewerError: "Too many requests. Try again shortly." });
    room.update({ interviewEndedAt: "2026-12-12T10:30:00.000Z", interviewElapsedMs: 1_800_000 });

    expect(screen.queryByTestId("header-end-error")).toBeNull();
  });
});

describe("The target control at phone width", () => {
  function targetEvents() {
    return mocks.calls.filter((call) => call.event === SocketEvents.INTERVIEW_TARGET_SET);
  }

  it("moves out of the header row into the menu", async () => {
    const user = userEvent.setup();
    renderRoom(running, 375);

    expect(header().queryByRole("button", { name: /target/i })).toBeNull();
    await user.click(header().getByRole("button", { name: /menu/i }));
    await user.click(screen.getByRole("menuitem", { name: "Add target" }));
    await user.type(screen.getByRole("spinbutton", { name: /target minutes/i }), "45");
    await user.click(screen.getByRole("button", { name: "Set" }));

    expect(targetEvents()).toEqual([
      { event: SocketEvents.INTERVIEW_TARGET_SET, args: [{ minutes: 45 }] },
    ]);
    expect(screen.queryByRole("spinbutton", { name: /target minutes/i })).toBeNull();
    expect(header().getByRole("button", { name: /menu/i })).toHaveFocus();
  });

  it("is not in the menu for the candidate", async () => {
    const user = userEvent.setup();
    renderRoom({ ...running, currentUserId: "u2" }, 375);

    await user.click(header().getByRole("button", { name: /menu/i }));

    expect(screen.queryByRole("menuitem", { name: /target/i })).toBeNull();
  });
});

describe("The target popover", () => {
  function renderTimer() {
    return render(
      <div>
        <InterviewTimer
          interviewStartedAt="2026-12-12T10:00:00.000Z"
          interviewEndedAt={null}
          interviewElapsedMs={0}
          interviewTargetMinutes={null}
          canSetTarget
          onSetTarget={vi.fn()}
        />
        <button type="button">Elsewhere</button>
      </div>,
    );
  }

  function form() {
    return screen.queryByRole("form", { name: "Interview target" });
  }

  it("closes on a click outside", async () => {
    const user = userEvent.setup();
    renderTimer();

    await user.click(screen.getByRole("button", { name: "Add interview target" }));
    expect(form()).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "Elsewhere" }));

    expect(form()).toBeNull();
  });

  it("stays open for a click inside", async () => {
    const user = userEvent.setup();
    renderTimer();

    await user.click(screen.getByRole("button", { name: "Add interview target" }));
    await user.click(screen.getByText("Target minutes"));

    expect(form()).not.toBeNull();
  });

  it("closes when focus leaves it", async () => {
    const user = userEvent.setup();
    renderTimer();

    await user.click(screen.getByRole("button", { name: "Add interview target" }));
    fireEvent.blur(screen.getByRole("spinbutton"), {
      relatedTarget: screen.getByRole("button", { name: "Elsewhere" }),
    });

    expect(form()).toBeNull();
  });

  it("uses the radius token and the menu surface", async () => {
    const user = userEvent.setup();
    renderTimer();

    await user.click(screen.getByRole("button", { name: "Add interview target" }));

    expect(form()).toHaveClass("ui-select-menu");
    expect(form()?.className).not.toMatch(/(^|\s)(rounded|shadow-lg)(\s|$)/);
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
