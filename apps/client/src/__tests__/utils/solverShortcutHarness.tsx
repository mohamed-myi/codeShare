import { SocketEvents } from "@codeshare/shared";
import { act, render, screen } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { RoomSessionPage } from "../../pages/RoomSessionPage.tsx";
import { SolverPage } from "../../pages/SolverPage.tsx";
import type { createMockSocket } from "./mock-socket.ts";
import { joinedAt, problemLoadedAt, syncAt } from "./roomOrderFixtures.ts";

/**
 * Shared helpers for the Solver shortcut and Tab hint tests (AC-F38, AC-F4).
 * Each test file sets its own platform and module mocks before importing this.
 */

type MockSocket = ReturnType<typeof createMockSocket>;

export function renderSolver() {
  return render(
    <MemoryRouter initialEntries={["/room/abc-xyz/session/solve"]}>
      <Routes>
        <Route path="/room/:roomCode/session" element={<RoomSessionPage />}>
          <Route path="solve" element={<SolverPage />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

/** Alice and Bob are in the room. With a problem, it is loaded and Run is enabled. */
export function joinRoom(socket: MockSocket, { withProblem }: { withProblem: boolean }) {
  act(() => {
    socket.trigger("connect");
    socket.trigger(SocketEvents.USER_JOINED, joinedAt(1, true));
    socket.trigger(SocketEvents.USER_JOINED, joinedAt(2, false));
    if (withProblem) {
      socket.trigger(SocketEvents.ROOM_SYNC, syncAt(3, { problemId: "p1" }));
      socket.trigger(SocketEvents.PROBLEM_LOADED, problemLoadedAt(3, "p1"));
    } else {
      socket.trigger(SocketEvents.ROOM_SYNC, syncAt(3, { problemId: null }));
    }
  });
}

export function startRun(socket: MockSocket) {
  act(() => {
    socket.trigger(SocketEvents.EXECUTION_STARTED, {
      executionType: "run",
      startedBy: "Alice",
      executionStaleInMs: 30_000,
      stateVersion: 10,
    });
  });
}

export function emitCount(socket: MockSocket, event: string) {
  return socket.emit.mock.calls.filter(([name]) => name === event).length;
}

export function editorInput() {
  return screen.getByTestId("mock-editor-input");
}

/**
 * The text a sighted or screen reader user gets as the button's tooltip: its
 * `title`, `aria-description`, the elements named by `aria-describedby`, and any
 * `role="tooltip"` shown on hover or focus.
 */
export async function tooltipText(user: UserEvent, button: HTMLElement): Promise<string> {
  await user.hover(button);
  const parts: string[] = [button.getAttribute("title") ?? ""];
  parts.push(button.getAttribute("aria-description") ?? "");
  for (const id of (button.getAttribute("aria-describedby") ?? "").split(/\s+/)) {
    if (id) parts.push(document.getElementById(id)?.textContent ?? "");
  }
  for (const tooltip of screen.queryAllByRole("tooltip")) parts.push(tooltip.textContent ?? "");
  return parts.join(" ");
}

/** The deepest elements whose text mentions Tab and the given key. */
export function findTabHints(keyPattern: RegExp): HTMLElement[] {
  const all = Array.from(document.body.querySelectorAll<HTMLElement>("*")).filter(
    (element) =>
      element.tagName !== "SCRIPT" &&
      element.tagName !== "STYLE" &&
      /\btab\b/i.test(element.textContent ?? "") &&
      keyPattern.test(element.textContent ?? ""),
  );
  return all.filter(
    (element) => !all.some((other) => other !== element && element.contains(other)),
  );
}

/** Tests run without CSS, so hidden means absent, `hidden`, `aria-hidden` or a hiding class. */
export function isShown(element: HTMLElement): boolean {
  let node: HTMLElement | null = element;
  while (node) {
    if (node.hidden || node.getAttribute("aria-hidden") === "true") return false;
    if (node.style.display === "none" || node.style.visibility === "hidden") return false;
    if (node.style.opacity === "0") return false;
    const classes = node.classList;
    if (
      classes.contains("hidden") ||
      classes.contains("invisible") ||
      classes.contains("opacity-0") ||
      classes.contains("sr-only")
    ) {
      return false;
    }
    node = node.parentElement;
  }
  return true;
}

export function shownTabHints(keyPattern: RegExp): HTMLElement[] {
  return findTabHints(keyPattern).filter(isShown);
}
