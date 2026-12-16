import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockMonaco, mockMonacoState, resetMockMonaco } from "./utils/mockMonacoEditor.tsx";

// Edge cases for live-test-fixes e02 (AC-L32, AC-L31) with the shared Monaco stand-in:
// the Tab mode key pressed in the editor runs the app's action, not Monaco's own toggle,
// and the editor remeasures its font once the hosted font loads, even if loading fails.

vi.mock("@monaco-editor/react", () => import("./utils/mockMonacoEditor.tsx"));
vi.mock("y-monaco", () => ({ MonacoBinding: vi.fn(() => ({ destroy: vi.fn() })) }));
vi.mock("../lib/monacoEnvironment.ts", () => ({}));
vi.mock("../providers/YjsProvider.tsx", () => ({
  useYjsContext: () => ({ doc: null, provider: null }),
}));

import { CodeEditor } from "../components/CodeEditor.tsx";

function setFonts(fonts: unknown) {
  Object.defineProperty(document, "fonts", { configurable: true, value: fonts });
}

function hintText(): string {
  return (screen.getByTestId("editor-tab-hint").textContent ?? "").replace(/\s+/g, " ").trim();
}

function tabFocusOptions(): unknown[] {
  return mockMonacoState.options
    .filter((options) => "tabFocusMode" in options)
    .map((options) => options.tabFocusMode);
}

beforeEach(() => {
  resetMockMonaco();
  setFonts({ ready: Promise.resolve(), load: () => Promise.resolve([]) });
  Object.defineProperty(window.navigator, "platform", { configurable: true, get: () => "Linux" });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("AC-L32: the Tab mode key in the editor", () => {
  it("runs the app's action on Ctrl+M, not Monaco's built-in toggle", () => {
    render(<CodeEditor />);
    const input = screen.getByTestId("mock-editor-input");
    act(() => input.focus());
    expect(hintText()).toBe("Press Ctrl+M to make Tab move focus out of the editor");

    fireEvent.keyDown(input, { key: "m", ctrlKey: true });
    expect(mockMonacoState.builtInTabFocusToggles).toBe(0);
    expect(tabFocusOptions()).toEqual([true]);
    expect(hintText()).toBe("Tab moves focus. Press Ctrl+M to make Tab indent.");

    fireEvent.keyDown(input, { key: "m", ctrlKey: true });
    expect(tabFocusOptions()).toEqual([true, false]);
    expect(hintText()).toBe("Press Ctrl+M to make Tab move focus out of the editor");
  });

  it("shows no hint while the editor doesn't have focus, in either mode", () => {
    render(<CodeEditor />);
    const input = screen.getByTestId("mock-editor-input");
    act(() => input.focus());
    fireEvent.keyDown(input, { key: "m", ctrlKey: true });
    act(() => input.blur());
    expect(hintText()).toBe("");
  });
});

describe("editor font measuring", () => {
  it("remeasures after the hosted editor font loads", async () => {
    let resolveLoad: (value: unknown) => void = () => undefined;
    const load = vi.fn(() => new Promise((resolve) => (resolveLoad = resolve)));
    setFonts({ ready: Promise.resolve(), load });
    const remeasure = vi.spyOn(mockMonaco.editor, "remeasureFonts");
    render(<CodeEditor />);

    await act(async () => {
      await Promise.resolve();
    });
    expect(load).toHaveBeenCalledWith(expect.stringContaining("JetBrains Mono"));
    expect(remeasure).not.toHaveBeenCalled();

    await act(async () => {
      resolveLoad([]);
      await Promise.resolve();
    });
    await vi.waitFor(() => expect(remeasure).toHaveBeenCalledTimes(1));
  });

  it("still remeasures when the font fails to load", async () => {
    setFonts({ ready: Promise.resolve(), load: () => Promise.reject(new Error("offline")) });
    const remeasure = vi.spyOn(mockMonaco.editor, "remeasureFonts");
    render(<CodeEditor />);
    await vi.waitFor(() => expect(remeasure).toHaveBeenCalledTimes(1));
  });
});
