import { SocketEvents } from "@codeshare/shared";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type ClientRoomState, initialRoomState } from "../reducers/roomReducer.ts";

// AC-F56: the editor-reset notice is a sticky notice with its button.

const mocks = vi.hoisted(() => ({
  room: { state: null as unknown as ClientRoomState, dispatch: vi.fn() },
  socket: { emit: vi.fn() },
  hints: { requestHint: vi.fn(), approveHint: vi.fn(), denyHint: vi.fn() },
}));

vi.mock("../hooks/useRoom.ts", () => ({ useRoom: () => mocks.room }));
vi.mock("../hooks/useSocket.ts", () => ({
  useSocket: () => ({ socket: mocks.socket, connected: true }),
}));
vi.mock("../hooks/useHints.ts", () => ({ useHints: () => mocks.hints }));
vi.mock("../providers/YjsProvider.tsx", () => ({
  useYjsContext: () => ({ doc: null, provider: null }),
}));
vi.mock("y-monaco", () => ({ MonacoBinding: vi.fn(() => ({ destroy: vi.fn() })) }));
vi.mock("@monaco-editor/react", () => ({ default: () => <div data-testid="mock-editor" /> }));
vi.mock("../lib/monacoEnvironment.ts", () => ({}));
vi.mock("react-resizable-panels", () => ({
  Panel: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Group: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Separator: () => <div />,
}));

import { SolverPage } from "../pages/SolverPage.tsx";

// The module doesn't exist until the feature is built, so it's loaded by path with its expected shape.
type NotifyInput = {
  kind: "error" | "info";
  text: string;
  action?: { label: string; onClick: () => void };
  isSticky?: boolean;
};
type NoticeModule = {
  NoticeProvider: (props: { children: ReactNode }) => ReactNode;
  useNotify: () => (input: NotifyInput) => unknown;
};
const NOTICE_MODULE_PATH = "../providers/NoticeProvider.tsx";
const { NoticeProvider } = (await import(/* @vite-ignore */ NOTICE_MODULE_PATH)) as NoticeModule;

const PREVIOUS_CODE = /previous problem/;

function setState(
  role: string,
  mode: "collaboration" | "interview",
  isEditorResetPending: boolean,
) {
  mocks.room.state = {
    ...initialRoomState,
    roomCode: "abc-xyz",
    mode,
    problemId: "p1",
    currentUserId: "u1",
    users: [
      { id: "u1", displayName: "Alice", role, connected: true },
      {
        id: "u2",
        displayName: "Bob",
        role: role === "peer" ? "peer" : "interviewer",
        connected: true,
      },
    ] as ClientRoomState["users"],
    isEditorResetPending,
  };
}

function ui() {
  return (
    <NoticeProvider>
      <div data-testid="page">
        <SolverPage />
      </div>
    </NoticeProvider>
  );
}

/** Tests run without CSS, so the overlay is checked by its positioning class. */
function isInOverlay(element: HTMLElement) {
  let node: HTMLElement | null = element;
  while (node) {
    if (node.classList.contains("fixed") || node.classList.contains("absolute")) return true;
    node = node.parentElement;
  }
  return false;
}

afterEach(() => {
  vi.useRealTimers();
  mocks.socket.emit.mockReset();
});

describe("editor-reset notice", () => {
  it("shows as a polite notice in the overlay, outside the Solver layout", () => {
    setState("peer", "collaboration", true);
    render(ui());

    const text = screen.getByText(PREVIOUS_CODE);
    expect(screen.getByTestId("page")).not.toContainElement(text);
    expect(isInOverlay(text)).toBe(true);
    expect(text.closest('[aria-live="polite"], [role="status"]')).not.toBeNull();
    expect(text.closest('[role="alert"]')).toBeNull();
  });

  it("carries the Reset editor button, which sends the reset", () => {
    setState("peer", "collaboration", true);
    render(ui());

    const button = screen.getByRole("button", { name: "Reset editor" });
    expect(screen.getByTestId("page")).not.toContainElement(button);

    fireEvent.click(button);
    expect(mocks.socket.emit).toHaveBeenCalledWith(SocketEvents.EDITOR_RESET);
  });

  it("stays while the reset is pending", () => {
    vi.useFakeTimers();
    setState("peer", "collaboration", true);
    render(ui());

    act(() => {
      vi.advanceTimersByTime(60_000);
    });

    const text = screen.getByText(PREVIOUS_CODE);
    expect(screen.getByTestId("page")).not.toContainElement(text);
  });

  it("tells a person who can't reset to wait, without the button", () => {
    setState("candidate", "interview", true);
    render(ui());

    const text = screen.getByText(PREVIOUS_CODE);
    expect(text).toHaveTextContent(/Waiting for the interviewer/);
    expect(screen.getByTestId("page")).not.toContainElement(text);
    expect(screen.queryByRole("button", { name: "Reset editor" })).toBeNull();
  });

  it("goes away once the room state says the editor is reset", () => {
    setState("peer", "collaboration", true);
    const { rerender } = render(ui());
    expect(screen.getByText(PREVIOUS_CODE)).toBeInTheDocument();

    setState("peer", "collaboration", false);
    rerender(ui());

    expect(screen.queryByText(PREVIOUS_CODE)).toBeNull();
    expect(screen.queryByRole("button", { name: "Reset editor" })).toBeNull();
  });

  it("is not shown when no reset is pending", () => {
    setState("peer", "collaboration", false);
    render(ui());

    expect(screen.queryByText(PREVIOUS_CODE)).toBeNull();
  });
});
