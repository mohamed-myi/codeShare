import { SocketEvents } from "@codeshare/shared";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockSocket } from "./utils/mock-socket.ts";

// AC-F38 and AC-F4 on a Mac: Cmd+Enter runs, Cmd+Shift+Enter submits, the tooltips show
// Cmd (or the command symbol), and the Tab hint shows Monaco's Mac key, Ctrl+Shift+M.
// solverShortcuts.test.tsx covers Windows and the rules shared by both platforms.

const mocks = vi.hoisted(() => {
  Object.defineProperty(window.navigator, "platform", {
    configurable: true,
    get: () => "MacIntel",
  });
  Object.defineProperty(window.navigator, "userAgent", {
    configurable: true,
    get: () =>
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36",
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
  tooltipText,
} from "./utils/solverShortcutHarness.tsx";

mocks.socket = createMockSocket();

/** Mac: Ctrl+Shift+M toggles whether Tab moves focus. */
const MAC_TAB_KEY = /ctrl\s*\+?\s*shift\s*\+?\s*m\b|⌃\s*⇧\s*m\b/i;
const OTHER_TAB_KEY = /ctrl\s*\+\s*m\b/i;
const CMD = "(?:cmd|command|⌘)";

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

describe("AC-F38 on a Mac", () => {
  it("Cmd+Enter on the page runs", async () => {
    renderSolver();
    joinRoom(mocks.socket, { withProblem: true });
    const user = userEvent.setup();

    await user.keyboard("{Meta>}{Enter}{/Meta}");

    expect(emitCount(mocks.socket, SocketEvents.CODE_RUN)).toBe(1);
    expect(emitCount(mocks.socket, SocketEvents.CODE_SUBMIT)).toBe(0);
  });

  it("Cmd+Shift+Enter on the page submits", async () => {
    renderSolver();
    joinRoom(mocks.socket, { withProblem: true });
    const user = userEvent.setup();

    await user.keyboard("{Meta>}{Shift>}{Enter}{/Shift}{/Meta}");

    expect(emitCount(mocks.socket, SocketEvents.CODE_SUBMIT)).toBe(1);
    expect(emitCount(mocks.socket, SocketEvents.CODE_RUN)).toBe(0);
  });

  it("Cmd+Enter in the editor runs once", async () => {
    renderSolver();
    joinRoom(mocks.socket, { withProblem: true });
    const user = userEvent.setup();
    await user.click(editorInput());

    await user.keyboard("{Meta>}{Enter}{/Meta}");

    expect(emitCount(mocks.socket, SocketEvents.CODE_RUN)).toBe(1);
  });

  it("Cmd+Shift+Enter in the editor submits once", async () => {
    renderSolver();
    joinRoom(mocks.socket, { withProblem: true });
    const user = userEvent.setup();
    await user.click(editorInput());

    await user.keyboard("{Meta>}{Shift>}{Enter}{/Shift}{/Meta}");

    expect(emitCount(mocks.socket, SocketEvents.CODE_SUBMIT)).toBe(1);
    expect(emitCount(mocks.socket, SocketEvents.CODE_RUN)).toBe(0);
  });

  it("the tooltips show Cmd for Run and Submit", async () => {
    renderSolver();
    joinRoom(mocks.socket, { withProblem: true });
    const user = userEvent.setup();

    const run = await tooltipText(user, screen.getByTestId("run-code-button"));
    const submit = await tooltipText(user, screen.getByTestId("submit-code-button"));

    expect(run).toMatch(new RegExp(`${CMD}\\s*\\+?\\s*(enter|↵|⏎)`, "i"));
    expect(run).not.toMatch(/shift|⇧/i);
    expect(submit).toMatch(new RegExp(`${CMD}\\s*\\+?\\s*(shift|⇧)\\s*\\+?\\s*(enter|↵|⏎)`, "i"));
  });
});

describe("AC-F4 on a Mac", () => {
  it("shows Ctrl+Shift+M as the Tab key while the editor has focus", async () => {
    renderSolver();
    joinRoom(mocks.socket, { withProblem: true });
    const user = userEvent.setup();
    expect(shownTabHints(MAC_TAB_KEY)).toHaveLength(0);

    await user.click(editorInput());

    const hints = shownTabHints(MAC_TAB_KEY);
    expect(hints).toHaveLength(1);
    expect(hints[0]).toBeVisible();
  });

  it("does not show the Windows key on a Mac", async () => {
    renderSolver();
    joinRoom(mocks.socket, { withProblem: true });
    const user = userEvent.setup();

    await user.click(editorInput());

    expect(shownTabHints(OTHER_TAB_KEY)).toHaveLength(0);
  });
});
