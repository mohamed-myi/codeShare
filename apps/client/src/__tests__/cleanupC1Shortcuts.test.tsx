import { SocketEvents } from "@codeshare/shared";
import { act, fireEvent } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockSocket } from "./utils/mock-socket.ts";

// Cleanup group c1 entry 5: holding the shortcut, or a second editor command before the
// server answers, sends Run or Submit only once. Any answer, or a 3-second fallback,
// unlocks the shortcut again.

const mocks = vi.hoisted(() => ({
  socket: null as unknown as ReturnType<typeof import("./utils/mock-socket.ts").createMockSocket>,
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  passThrough: ({ children }: { children: ReactNode }) => children,
  doc: { getText: () => ({}) },
}));

vi.mock("../hooks/useSocket.ts", () => ({
  useSocket: () => ({
    socket: mocks.socket,
    connected: mocks.socket.connected,
    connectionError: null,
  }),
}));
vi.mock("../providers/SocketProvider.tsx", () => ({ SocketProvider: mocks.passThrough }));
vi.mock("../providers/YjsProvider.tsx", () => ({
  YjsProvider: mocks.passThrough,
  useYjsContext: () => ({ doc: mocks.doc, provider: null }),
}));
vi.mock("../lib/logger.ts", () => ({ getBrowserLogger: () => mocks.logger }));
vi.mock("../lib/testControls.ts", () => ({ getJoinAckDelayMs: () => 0 }));
vi.mock("y-monaco", () => ({ MonacoBinding: vi.fn(() => ({ destroy: vi.fn() })) }));
vi.mock("@monaco-editor/react", () => import("./utils/mockMonacoEditor.tsx"));
vi.mock("../lib/monacoEnvironment.ts", () => ({}));
vi.mock("react-resizable-panels", () => ({
  Panel: ({ children, ...props }: { children: ReactNode; [key: string]: unknown }) => (
    <div data-testid={`panel-${props.id ?? "unknown"}`}>{children}</div>
  ),
  Group: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Separator: ({ id }: { id?: string }) => <div data-testid={id ?? "resize-handle"} />,
}));

import { KeyCode, KeyMod, mockMonacoState, resetMockMonaco } from "./utils/mockMonacoEditor.tsx";
import { emitCount, joinRoom, renderSolver, startRun } from "./utils/solverShortcutHarness.tsx";

mocks.socket = createMockSocket();

/** Runs the editor's own command for a key, as Monaco does when the key is pressed. */
function runEditorCommand(keybinding: number): void {
  const commands = mockMonacoState.commands.filter((command) => command.keybinding === keybinding);
  expect(commands.length).toBeGreaterThan(0);
  act(() => {
    for (const command of commands) command.run();
  });
}

const CTRL_ENTER = KeyMod.CtrlCmd | KeyCode.Enter;
const CTRL_SHIFT_ENTER = KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.Enter;

beforeEach(() => {
  sessionStorage.setItem("displayName", "Alice");
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { ready: Promise.resolve() },
  });
});

afterEach(() => {
  vi.useRealTimers();
  sessionStorage.clear();
  localStorage.clear();
  mocks.socket.reset();
  resetMockMonaco();
});

describe("entry 5: auto-repeat from the page", () => {
  it("sends nothing for a keydown with repeat set", () => {
    renderSolver();
    joinRoom(mocks.socket, { withProblem: true });

    const event = new KeyboardEvent("keydown", {
      key: "Enter",
      ctrlKey: true,
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      document.body.dispatchEvent(event);
    });

    expect(emitCount(mocks.socket, SocketEvents.CODE_RUN)).toBe(0);
    // Still stops a focused button from treating the Enter as a click.
    expect(event.defaultPrevented).toBe(true);
  });

  it("sends 1 run for a press followed by repeats", () => {
    renderSolver();
    joinRoom(mocks.socket, { withProblem: true });

    fireEvent.keyDown(document.body, { key: "Enter", ctrlKey: true });
    fireEvent.keyDown(document.body, { key: "Enter", ctrlKey: true, repeat: true });
    fireEvent.keyDown(document.body, { key: "Enter", ctrlKey: true, repeat: true });

    expect(emitCount(mocks.socket, SocketEvents.CODE_RUN)).toBe(1);
  });
});

describe("entry 5: a second editor command before the server answers", () => {
  it("sends 1 CODE_RUN for 2 commands before EXECUTION_STARTED", () => {
    renderSolver();
    joinRoom(mocks.socket, { withProblem: true });

    runEditorCommand(CTRL_ENTER);
    runEditorCommand(CTRL_ENTER);

    expect(emitCount(mocks.socket, SocketEvents.CODE_RUN)).toBe(1);
  });

  it("sends 1 CODE_SUBMIT for 2 commands before EXECUTION_STARTED", () => {
    renderSolver();
    joinRoom(mocks.socket, { withProblem: true });

    runEditorCommand(CTRL_SHIFT_ENTER);
    runEditorCommand(CTRL_SHIFT_ENTER);

    expect(emitCount(mocks.socket, SocketEvents.CODE_SUBMIT)).toBe(1);
  });

  it("unlocks once the run is over", () => {
    renderSolver();
    joinRoom(mocks.socket, { withProblem: true });

    runEditorCommand(CTRL_ENTER);
    startRun(mocks.socket);
    act(() => {
      mocks.socket.trigger(SocketEvents.EXECUTION_RESULT, {
        type: "run",
        passed: 1,
        total: 1,
        results: [],
        stateVersion: 20,
      });
    });
    runEditorCommand(CTRL_ENTER);

    expect(emitCount(mocks.socket, SocketEvents.CODE_RUN)).toBe(2);
  });

  it("unlocks after the fallback timer when the server never answers", () => {
    vi.useFakeTimers();
    renderSolver();
    joinRoom(mocks.socket, { withProblem: true });

    runEditorCommand(CTRL_ENTER);
    act(() => {
      vi.advanceTimersByTime(2_999);
    });
    runEditorCommand(CTRL_ENTER);
    expect(emitCount(mocks.socket, SocketEvents.CODE_RUN)).toBe(1);

    act(() => {
      vi.advanceTimersByTime(1);
    });
    runEditorCommand(CTRL_ENTER);
    expect(emitCount(mocks.socket, SocketEvents.CODE_RUN)).toBe(2);
  });

  it("the Run button is not locked by a pending shortcut", () => {
    renderSolver();
    joinRoom(mocks.socket, { withProblem: true });

    runEditorCommand(CTRL_ENTER);
    act(() => {
      (document.querySelector("[data-testid='run-code-button']") as HTMLButtonElement).click();
    });

    expect(emitCount(mocks.socket, SocketEvents.CODE_RUN)).toBe(2);
  });
});
