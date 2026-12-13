import { SocketEvents } from "@codeshare/shared";
import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockSocket } from "./utils/mock-socket.ts";

// The Add Test Case form (e03): the page's Run and Submit shortcuts do nothing inside it
// (AC-M7a, AC-L44d), and its typed values outlive a tab switch, a partner's run and a resent
// problem, and clear for a different problem (AC-M7b, AC-XE5a, AC-XE5b).
// This file runs as a Windows browser, so the shortcut key is Ctrl.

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
vi.mock("react-resizable-panels", () => import("./utils/mockResizablePanels.tsx"));

import { resetMockMonaco } from "./utils/mockMonacoEditor.tsx";
import { problemLoadedAt } from "./utils/roomOrderFixtures.ts";
import { emitCount, joinRoom, renderSolver } from "./utils/solverShortcutHarness.tsx";

mocks.socket = createMockSocket();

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

function resultsTab(name: string): HTMLElement {
  return screen.getByRole("tab", { name: new RegExp(`^${name}`) });
}

async function openTestCases(user: ReturnType<typeof userEvent.setup>) {
  await user.click(resultsTab("Test Cases"));
  return screen.getByLabelText("n") as HTMLInputElement;
}

function partnerRun(stateVersion: number) {
  act(() => {
    mocks.socket.trigger(SocketEvents.EXECUTION_STARTED, {
      executionType: "run",
      startedBy: "Bob",
      executionStaleInMs: 30_000,
      stateVersion,
    });
  });
}

describe("AC-M7a, AC-L44d: the shortcuts do nothing inside the Add Test Case form", () => {
  it.each([
    ["Ctrl+Enter", "{Control>}{Enter}{/Control}"],
    ["Ctrl+Shift+Enter", "{Control>}{Shift>}{Enter}{/Shift}{/Control}"],
  ])("%s in a field sends nothing and keeps the values, the tab and focus", async (_l, keys) => {
    renderSolver();
    joinRoom(mocks.socket, { withProblem: true });
    const user = userEvent.setup();
    const field = await openTestCases(user);
    await user.type(field, "5");
    await user.type(screen.getByLabelText("Expected Output"), "5");
    await user.click(field);

    await user.keyboard(keys);

    expect(emitCount(mocks.socket, SocketEvents.CODE_RUN)).toBe(0);
    expect(emitCount(mocks.socket, SocketEvents.CODE_SUBMIT)).toBe(0);
    expect(emitCount(mocks.socket, SocketEvents.TESTCASE_ADD)).toBe(0);
    expect((screen.getByLabelText("n") as HTMLInputElement).value).toBe("5");
    expect(screen.getByLabelText("Expected Output")).toHaveProperty("value", "5");
    expect(resultsTab("Test Cases").getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(screen.getByLabelText("n"));
  });

  it("plain Enter in a field still adds the case", async () => {
    renderSolver();
    joinRoom(mocks.socket, { withProblem: true });
    const user = userEvent.setup();
    const field = await openTestCases(user);
    await user.type(field, "5");
    await user.type(screen.getByLabelText("Expected Output"), "5{Enter}");

    expect(emitCount(mocks.socket, SocketEvents.TESTCASE_ADD)).toBe(1);
  });

  it("Ctrl+Enter outside the form still runs", async () => {
    renderSolver();
    joinRoom(mocks.socket, { withProblem: true });
    const user = userEvent.setup();
    await openTestCases(user);
    act(() => resultsTab("Test Cases").focus());

    await user.keyboard("{Control>}{Enter}{/Control}");

    expect(emitCount(mocks.socket, SocketEvents.CODE_RUN)).toBe(1);
  });
});

describe("AC-M7b, AC-XE5a, AC-XE5b: the typed values stay with the problem", () => {
  it("stay after switching to another Results tab and back", async () => {
    renderSolver();
    joinRoom(mocks.socket, { withProblem: true });
    const user = userEvent.setup();
    await user.type(await openTestCases(user), "12");

    await user.click(resultsTab("Results"));
    expect(screen.queryByLabelText("n")).toBeNull();
    const field = await openTestCases(user);

    expect(field.value).toBe("12");
  });

  it("stay when the partner's run brings Results forward", async () => {
    renderSolver();
    joinRoom(mocks.socket, { withProblem: true });
    const user = userEvent.setup();
    await user.type(await openTestCases(user), "7");

    partnerRun(5);
    expect(resultsTab("Results").getAttribute("aria-selected")).toBe("true");

    expect((await openTestCases(user)).value).toBe("7");
  });

  it("stay when the room sends the same problem again", async () => {
    renderSolver();
    joinRoom(mocks.socket, { withProblem: true });
    const user = userEvent.setup();
    await user.type(await openTestCases(user), "7");

    act(() => mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, problemLoadedAt(6, "p1")));

    expect((screen.getByLabelText("n") as HTMLInputElement).value).toBe("7");
  });

  it("clear when a different problem is loaded", async () => {
    renderSolver();
    joinRoom(mocks.socket, { withProblem: true });
    const user = userEvent.setup();
    await user.type(await openTestCases(user), "7");

    act(() => mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, problemLoadedAt(6, "p2")));

    expect((screen.getByLabelText("n") as HTMLInputElement).value).toBe("");
  });

  it("stay cleared when the earlier problem is loaded again", async () => {
    renderSolver();
    joinRoom(mocks.socket, { withProblem: true });
    const user = userEvent.setup();
    await user.type(await openTestCases(user), "7");

    act(() => mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, problemLoadedAt(6, "p2")));
    act(() => mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, problemLoadedAt(7, "p1")));

    expect((screen.getByLabelText("n") as HTMLInputElement).value).toBe("");
  });
});
