import { render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// Cleanup c1 entry 18: the editor's Run and Submit keys are Monaco actions, whose
// disposables are released when the editor unmounts, so a remount adds no extra binding.

const harness = vi.hoisted(() => ({
  actions: [] as Array<{
    id: string;
    keybindings?: number[];
    run: () => void;
    dispose: ReturnType<typeof vi.fn>;
  }>,
}));

vi.mock("y-monaco", () => ({ MonacoBinding: vi.fn(() => ({ destroy: vi.fn() })) }));
vi.mock("../lib/monacoEnvironment.ts", () => ({}));
vi.mock("../providers/YjsProvider.tsx", () => ({
  useYjsContext: () => ({ doc: null, provider: null }),
}));

vi.mock("@monaco-editor/react", async () => {
  const React = await import("react");
  const disposable = () => ({ dispose: vi.fn() });
  const editor = {
    getValue: () => "",
    setValue: () => undefined,
    getModel: () => null,
    layout: () => undefined,
    onDidFocusEditorText: () => disposable(),
    onDidBlurEditorText: () => disposable(),
    addCommand: vi.fn(),
    addAction: (action: { id: string; keybindings?: number[]; run: () => void }) => {
      const handle = disposable();
      harness.actions.push({ ...action, dispose: handle.dispose });
      return handle;
    },
  };
  const monaco = {
    KeyMod: { CtrlCmd: 2048, Shift: 1024, Alt: 512, WinCtrl: 256 },
    KeyCode: { Enter: 3 },
    editor: { defineTheme: () => undefined, remeasureFonts: () => undefined },
  };
  return {
    default: (props: { onMount?: (editor: unknown, monaco: unknown) => void }) => {
      const { onMount } = props;
      React.useEffect(() => {
        onMount?.(editor, monaco);
      }, [onMount]);
      return React.createElement("div", { "data-testid": "mock-editor" });
    },
  };
});

import { CodeEditor } from "../components/CodeEditor.tsx";

const CTRL_ENTER = 2048 | 3;
const CTRL_SHIFT_ENTER = 2048 | 1024 | 3;

Object.defineProperty(document, "fonts", {
  configurable: true,
  value: { ready: Promise.resolve() },
});

afterEach(() => {
  harness.actions = [];
});

describe("cleanup c1 entry 18: Monaco shortcut bindings", () => {
  it("adds Run and Submit as actions with unique ids and the shortcut keys", () => {
    const onRun = vi.fn();
    const onSubmit = vi.fn();
    render(<CodeEditor onRun={onRun} onSubmit={onSubmit} />);

    expect(harness.actions.map((action) => action.id)).toEqual([
      "codeshare.run",
      "codeshare.submit",
      // AC-L32 (live-test-fixes e02) adds the Tab mode action.
      "codeshare.toggleTabFocus",
    ]);
    const [run, submit] = harness.actions;
    expect(run?.keybindings).toEqual([CTRL_ENTER]);
    expect(submit?.keybindings).toEqual([CTRL_SHIFT_ENTER]);

    run?.run();
    expect(onRun).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
    submit?.run();
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("disposes every action when the editor unmounts", () => {
    const { unmount } = render(<CodeEditor onRun={vi.fn()} onSubmit={vi.fn()} />);
    // Run, Submit and the Tab mode action (AC-L32).
    expect(harness.actions).toHaveLength(3);
    for (const action of harness.actions) expect(action.dispose).not.toHaveBeenCalled();

    unmount();

    for (const action of harness.actions) expect(action.dispose).toHaveBeenCalledTimes(1);
  });

  it("calls the latest handlers after a rerender", () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = render(<CodeEditor onRun={first} />);
    rerender(<CodeEditor onRun={second} />);

    harness.actions[0]?.run();

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});
