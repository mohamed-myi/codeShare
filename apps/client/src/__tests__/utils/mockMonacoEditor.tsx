import { useEffect, useRef } from "react";

/**
 * A stand-in for `@monaco-editor/react` that behaves like Monaco at the edges
 * the Solver shortcut tests use:
 *
 * - The editor's input is a focusable textarea inside the editor container.
 * - Focus and blur fire the editor's focus listeners and bubble as DOM events.
 * - A keydown first reaches `editor.onKeyDown` listeners, then commands added with
 *   `editor.addCommand` or `editor.addAction`. A matching command runs, and the
 *   key event is stopped there, as Monaco does.
 * - Cmd/Ctrl+Enter and Cmd/Ctrl+Shift+Enter are Monaco's own "insert line" keys,
 *   so without a command of the app's own, Monaco stops them at the editor too.
 * - Ctrl+M is Monaco's own "Toggle Tab key moves focus" key: without a command of the
 *   app's own, the mock counts a built-in toggle and stops the key.
 * - `editor.updateOptions` records each options object in `mockMonacoState.options`.
 *
 * Usage: `vi.mock("@monaco-editor/react", () => import("./utils/mockMonacoEditor.tsx"))`.
 */

export const KeyMod = { CtrlCmd: 2048, Shift: 1024, Alt: 512, WinCtrl: 256 } as const;
export const KeyCode = { Enter: 3, Tab: 2, Escape: 9, KeyM: 43 } as const;

type Listener = (...args: unknown[]) => void;

interface MonacoKeyEvent {
  keyCode: number;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  browserEvent: KeyboardEvent;
  preventDefault(): void;
  stopPropagation(): void;
  equals(keybinding: number): boolean;
}

function disposable() {
  return { dispose: () => undefined };
}

function keyCodeOf(key: string): number {
  if (key === "Enter") return KeyCode.Enter;
  if (key === "Tab") return KeyCode.Tab;
  if (key === "Escape") return KeyCode.Escape;
  if (key.toLowerCase() === "m") return KeyCode.KeyM;
  return 0;
}

/** Monaco's CtrlCmd is Cmd on a Mac and Ctrl elsewhere. The mock accepts either. */
function keybindingOf(event: KeyboardEvent): number {
  let value = keyCodeOf(event.key);
  if (event.ctrlKey || event.metaKey) value |= KeyMod.CtrlCmd;
  if (event.shiftKey) value |= KeyMod.Shift;
  if (event.altKey) value |= KeyMod.Alt;
  return value;
}

function withoutWinCtrl(keybinding: number): number {
  return keybinding & ~KeyMod.WinCtrl;
}

export function createMockMonacoState() {
  return {
    commands: [] as Array<{ keybinding: number; run: Listener }>,
    keyDownListeners: [] as Listener[],
    focusListeners: [] as Listener[],
    blurListeners: [] as Listener[],
    options: [] as Array<Record<string, unknown>>,
    builtInTabFocusToggles: 0,
  };
}

export const mockMonacoState = createMockMonacoState();

export function resetMockMonaco() {
  const fresh = createMockMonacoState();
  mockMonacoState.commands = fresh.commands;
  mockMonacoState.keyDownListeners = fresh.keyDownListeners;
  mockMonacoState.focusListeners = fresh.focusListeners;
  mockMonacoState.blurListeners = fresh.blurListeners;
  mockMonacoState.options = fresh.options;
  mockMonacoState.builtInTabFocusToggles = fresh.builtInTabFocusToggles;
}

class Range {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;

  constructor(
    startLineNumber: number,
    startColumn: number,
    endLineNumber: number,
    endColumn: number,
  ) {
    this.startLineNumber = startLineNumber;
    this.startColumn = startColumn;
    this.endLineNumber = endLineNumber;
    this.endColumn = endColumn;
  }
}

export const mockMonaco = {
  KeyMod,
  KeyCode,
  Range,
  editor: {
    defineTheme: () => undefined,
    remeasureFonts: () => undefined,
    setModelLanguage: () => undefined,
  },
  languages: {},
};

function createMockEditor(textarea: HTMLTextAreaElement) {
  let value = "";
  return {
    getValue: () => value,
    setValue: (next: string) => {
      value = next;
    },
    getModel: () => null,
    getDomNode: () => textarea.parentElement,
    focus: () => textarea.focus(),
    hasTextFocus: () => document.activeElement === textarea,
    hasWidgetFocus: () => document.activeElement === textarea,
    layout: () => undefined,
    updateOptions: (options: Record<string, unknown>) => {
      mockMonacoState.options.push(options);
    },
    deltaDecorations: () => [],
    createDecorationsCollection: () => ({ clear: () => undefined, set: () => undefined }),
    revealLineInCenterIfOutsideViewport: () => undefined,
    addCommand: (keybinding: number, run: Listener) => {
      mockMonacoState.commands.push({ keybinding: withoutWinCtrl(keybinding), run });
      return `command-${mockMonacoState.commands.length}`;
    },
    addAction: (action: { keybindings?: number[]; run: Listener }) => {
      for (const keybinding of action.keybindings ?? []) {
        mockMonacoState.commands.push({ keybinding: withoutWinCtrl(keybinding), run: action.run });
      }
      return disposable();
    },
    onKeyDown: (listener: Listener) => {
      mockMonacoState.keyDownListeners.push(listener);
      return disposable();
    },
    onDidFocusEditorText: (listener: Listener) => {
      mockMonacoState.focusListeners.push(listener);
      return disposable();
    },
    onDidFocusEditorWidget: (listener: Listener) => {
      mockMonacoState.focusListeners.push(listener);
      return disposable();
    },
    onDidBlurEditorText: (listener: Listener) => {
      mockMonacoState.blurListeners.push(listener);
      return disposable();
    },
    onDidBlurEditorWidget: (listener: Listener) => {
      mockMonacoState.blurListeners.push(listener);
      return disposable();
    },
    onDidChangeModelContent: () => disposable(),
    onDidChangeCursorPosition: () => disposable(),
    onDidChangeCursorSelection: () => disposable(),
    onDidDispose: () => disposable(),
    dispose: () => undefined,
  };
}

interface MockEditorProps {
  beforeMount?: (monaco: unknown) => void;
  onMount?: (editor: unknown, monaco: unknown) => void;
  options?: { readOnly?: boolean };
}

export default function MockMonacoEditor({ beforeMount, onMount, options }: MockEditorProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const beforeMountRef = useRef(beforeMount);
  const onMountRef = useRef(onMount);

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;

    function handleKeyDown(event: KeyboardEvent) {
      const keybinding = keybindingOf(event);
      const monacoEvent: MonacoKeyEvent = {
        keyCode: keyCodeOf(event.key),
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        browserEvent: event,
        preventDefault: () => event.preventDefault(),
        stopPropagation: () => event.stopPropagation(),
        equals: (other: number) => withoutWinCtrl(other) === keybinding,
      };
      for (const listener of mockMonacoState.keyDownListeners) listener(monacoEvent);
      if (event.defaultPrevented) return;

      const command = mockMonacoState.commands.find((entry) => entry.keybinding === keybinding);
      if (command) {
        command.run();
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      // Monaco's built-in "insert line after/before" bindings.
      if (
        keybinding === (KeyMod.CtrlCmd | KeyCode.Enter) ||
        keybinding === (KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.Enter)
      ) {
        event.preventDefault();
        event.stopPropagation();
      }
      // Monaco's built-in "Toggle Tab key moves focus" binding.
      if (keybinding === (KeyMod.CtrlCmd | KeyCode.KeyM)) {
        mockMonacoState.builtInTabFocusToggles += 1;
        event.preventDefault();
        event.stopPropagation();
      }
    }
    function handleFocus() {
      for (const listener of mockMonacoState.focusListeners) listener();
    }
    function handleBlur() {
      for (const listener of mockMonacoState.blurListeners) listener();
    }

    textarea.addEventListener("keydown", handleKeyDown);
    textarea.addEventListener("focus", handleFocus);
    textarea.addEventListener("blur", handleBlur);

    beforeMountRef.current?.(mockMonaco);
    onMountRef.current?.(createMockEditor(textarea), mockMonaco);

    return () => {
      textarea.removeEventListener("keydown", handleKeyDown);
      textarea.removeEventListener("focus", handleFocus);
      textarea.removeEventListener("blur", handleBlur);
    };
  }, []);

  return (
    <div data-testid="mock-editor" data-readonly={String(options?.readOnly ?? false)}>
      <textarea ref={textareaRef} aria-label="Editor content" data-testid="mock-editor-input" />
    </div>
  );
}
