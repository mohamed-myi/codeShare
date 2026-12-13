import { SocketEvents } from "@codeshare/shared";
import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockSocket } from "./utils/mock-socket.ts";

// AC-F38: Cmd/Ctrl+Enter runs and Cmd/Ctrl+Shift+Enter submits, from the editor and from
// the page. The Run and Submit tooltips show the shortcuts (also AC-F47).
// AC-F4: while the editor has focus, a visible hint shows the key that makes Tab move focus
// out of the editor, for the user's platform.
// This file runs as a Windows browser; solverShortcutsMac.test.tsx covers a Mac.

const mocks = vi.hoisted(() => {
  Object.defineProperty(window.navigator, "platform", {
    configurable: true,
    get: () => "Win32",
  });
  Object.defineProperty(window.navigator, "userAgent", {
    configurable: true,
    get: () =>
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36",
  });
  return {
    socket: null as unknown as ReturnType<typeof import("./utils/mock-socket.ts").createMockSocket>,
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    passThrough: ({ children }: { children: ReactNode }) => children,
    doc: { getText: () => ({}) },
  };
});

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

import { resetMockMonaco } from "./utils/mockMonacoEditor.tsx";
import {
  editorInput,
  emitCount,
  joinRoom,
  renderSolver,
  shownTabHints,
  startRun,
  tooltipText,
} from "./utils/solverShortcutHarness.tsx";

mocks.socket = createMockSocket();

/** Windows and Linux: Ctrl+M toggles whether Tab moves focus. */
const TAB_KEY = /ctrl\s*\+\s*m\b/i;

beforeEach(() => {
  sessionStorage.setItem("displayName", "Alice");
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { ready: Promise.resolve() },
  });
});

afterEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  mocks.socket.reset();
  resetMockMonaco();
});

describe("AC-F38: shortcuts from the page", () => {
  it("Ctrl+Enter runs the visible tests", async () => {
    renderSolver();
    joinRoom(mocks.socket, { withProblem: true });
    const user = userEvent.setup();

    await user.keyboard("{Control>}{Enter}{/Control}");

    expect(emitCount(mocks.socket, SocketEvents.CODE_RUN)).toBe(1);
    expect(emitCount(mocks.socket, SocketEvents.CODE_SUBMIT)).toBe(0);
  });

  it("Ctrl+Shift+Enter submits and does not also run", async () => {
    renderSolver();
    joinRoom(mocks.socket, { withProblem: true });
    const user = userEvent.setup();

    await user.keyboard("{Control>}{Shift>}{Enter}{/Shift}{/Control}");

    expect(emitCount(mocks.socket, SocketEvents.CODE_SUBMIT)).toBe(1);
    expect(emitCount(mocks.socket, SocketEvents.CODE_RUN)).toBe(0);
  });

  it("works while a toolbar control has focus", async () => {
    renderSolver();
    joinRoom(mocks.socket, { withProblem: true });
    const user = userEvent.setup();
    act(() => screen.getByTestId("toggle-problem-panel").focus());

    await user.keyboard("{Control>}{Enter}{/Control}");

    expect(emitCount(mocks.socket, SocketEvents.CODE_RUN)).toBe(1);
  });

  it("plain Enter and Shift+Enter run and submit nothing", async () => {
    renderSolver();
    joinRoom(mocks.socket, { withProblem: true });
    const user = userEvent.setup();

    await user.keyboard("{Enter}");
    await user.keyboard("{Shift>}{Enter}{/Shift}");

    expect(emitCount(mocks.socket, SocketEvents.CODE_RUN)).toBe(0);
    expect(emitCount(mocks.socket, SocketEvents.CODE_SUBMIT)).toBe(0);
  });

  it("does nothing while no problem is picked, like the disabled buttons", async () => {
    renderSolver();
    joinRoom(mocks.socket, { withProblem: false });
    const user = userEvent.setup();

    await user.keyboard("{Control>}{Enter}{/Control}");
    await user.keyboard("{Control>}{Shift>}{Enter}{/Shift}{/Control}");

    expect(emitCount(mocks.socket, SocketEvents.CODE_RUN)).toBe(0);
    expect(emitCount(mocks.socket, SocketEvents.CODE_SUBMIT)).toBe(0);
  });

  it("does not start a second run while code is running", async () => {
    renderSolver();
    joinRoom(mocks.socket, { withProblem: true });
    const user = userEvent.setup();
    startRun(mocks.socket);

    await user.keyboard("{Control>}{Enter}{/Control}");
    await user.keyboard("{Control>}{Shift>}{Enter}{/Shift}{/Control}");

    expect(emitCount(mocks.socket, SocketEvents.CODE_RUN)).toBe(0);
    expect(emitCount(mocks.socket, SocketEvents.CODE_SUBMIT)).toBe(0);
  });

  it("stops listening after the Solver unmounts", async () => {
    const view = renderSolver();
    joinRoom(mocks.socket, { withProblem: true });
    const user = userEvent.setup();
    view.unmount();

    await user.keyboard("{Control>}{Enter}{/Control}");

    expect(emitCount(mocks.socket, SocketEvents.CODE_RUN)).toBe(0);
  });
});

describe("AC-F38: shortcuts from the editor", () => {
  it("Ctrl+Enter in the editor runs once", async () => {
    renderSolver();
    joinRoom(mocks.socket, { withProblem: true });
    const user = userEvent.setup();
    await user.click(editorInput());

    await user.keyboard("{Control>}{Enter}{/Control}");

    expect(emitCount(mocks.socket, SocketEvents.CODE_RUN)).toBe(1);
    expect(emitCount(mocks.socket, SocketEvents.CODE_SUBMIT)).toBe(0);
  });

  it("Ctrl+Shift+Enter in the editor submits once and does not run", async () => {
    renderSolver();
    joinRoom(mocks.socket, { withProblem: true });
    const user = userEvent.setup();
    await user.click(editorInput());

    await user.keyboard("{Control>}{Shift>}{Enter}{/Shift}{/Control}");

    expect(emitCount(mocks.socket, SocketEvents.CODE_SUBMIT)).toBe(1);
    expect(emitCount(mocks.socket, SocketEvents.CODE_RUN)).toBe(0);
  });

  it("does not run from the editor while code is running", async () => {
    renderSolver();
    joinRoom(mocks.socket, { withProblem: true });
    const user = userEvent.setup();
    startRun(mocks.socket);
    await user.click(editorInput());

    await user.keyboard("{Control>}{Enter}{/Control}");

    expect(emitCount(mocks.socket, SocketEvents.CODE_RUN)).toBe(0);
  });
});

describe("AC-F38 and AC-F47: Run and Submit tooltips", () => {
  it("the Run tooltip shows Ctrl+Enter", async () => {
    renderSolver();
    joinRoom(mocks.socket, { withProblem: true });
    const user = userEvent.setup();

    const text = await tooltipText(user, screen.getByTestId("run-code-button"));

    expect(text).toMatch(/ctrl\s*\+\s*enter/i);
    expect(text).not.toMatch(/shift/i);
  });

  it("the Submit tooltip shows Ctrl+Shift+Enter", async () => {
    renderSolver();
    joinRoom(mocks.socket, { withProblem: true });
    const user = userEvent.setup();

    const text = await tooltipText(user, screen.getByTestId("submit-code-button"));

    expect(text).toMatch(/ctrl\s*\+\s*shift\s*\+\s*enter/i);
  });
});

describe("AC-F4: Tab hint while the editor has focus", () => {
  it("shows no hint before the editor has focus", () => {
    renderSolver();
    joinRoom(mocks.socket, { withProblem: true });

    expect(shownTabHints(TAB_KEY)).toHaveLength(0);
  });

  it("shows Ctrl+M as the key that makes Tab move focus out, on Windows", async () => {
    renderSolver();
    joinRoom(mocks.socket, { withProblem: true });
    const user = userEvent.setup();

    await user.click(editorInput());

    const hints = shownTabHints(TAB_KEY);
    expect(hints).toHaveLength(1);
    expect(hints[0]).toBeVisible();
    expect(hints[0].textContent ?? "").not.toMatch(/shift/i);
  });

  it("hides the hint again when focus leaves the editor", async () => {
    renderSolver();
    joinRoom(mocks.socket, { withProblem: true });
    const user = userEvent.setup();
    await user.click(editorInput());
    expect(shownTabHints(TAB_KEY)).toHaveLength(1);

    await user.click(screen.getByTestId("toggle-problem-panel"));

    expect(shownTabHints(TAB_KEY)).toHaveLength(0);
  });
});
