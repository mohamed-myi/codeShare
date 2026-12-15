import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Acceptance tests for longrun live-test-fixes task e02-editor.
// AC-L31 and AC-XE4: every color in the editor themes is a 6 or 8 digit hex value, and the
// selection and border colors are the theme's text color (`editor.foreground`) plus an alpha:
// `1F` for the selection and the input border, `0F` for the widget borders.
// AC-L32: the Tab mode key (Ctrl+M, or Ctrl+Shift+M on a Mac) is an editor action that
// switches what Tab does, and the hint follows the current mode.
// AC-L36: below 768 px the Tab hint sits at the top right of the editor, at 768 px and wider
// at the bottom right. Client tests run without CSS, so this file checks the breakpoint
// classes; e2e/tests/91-editor.spec.ts checks the real boxes (R-17).
//
// Monaco is replaced by a stand-in that records the themes the editor defines, the actions
// it adds and the options it updates, which are the public edges Monaco gives the app.

const KEY_MOD = { CtrlCmd: 2048, Shift: 1024, Alt: 512, WinCtrl: 256 } as const;
const KEY_CODE = { Enter: 3, Tab: 2, Escape: 9, KeyM: 43 } as const;

/** Monaco's own "Toggle Tab key moves focus" bindings. */
const OTHER_TAB_BINDING = KEY_MOD.CtrlCmd | KEY_CODE.KeyM;
const MAC_TAB_BINDING = KEY_MOD.WinCtrl | KEY_MOD.Shift | KEY_CODE.KeyM;

interface RecordedAction {
  id: string;
  keybindings: number[];
  run: () => unknown;
  disposed: boolean;
}

interface ThemeData {
  base?: string;
  rules?: Array<{ token: string; foreground?: string; background?: string }>;
  colors: Record<string, string>;
}

const monacoMock = vi.hoisted(() => ({
  themes: new Map<string, ThemeData>(),
  actions: [] as RecordedAction[],
  updateOptions: vi.fn(),
  focusListeners: [] as Array<() => void>,
  blurListeners: [] as Array<() => void>,
}));

vi.mock("y-monaco", () => ({ MonacoBinding: vi.fn(() => ({ destroy: vi.fn() })) }));
vi.mock("../lib/monacoEnvironment.ts", () => ({}));
vi.mock("../providers/YjsProvider.tsx", () => ({
  useYjsContext: () => ({ doc: null, provider: null }),
}));

vi.mock("@monaco-editor/react", async () => {
  const { useEffect } = await import("react");
  const disposable = () => ({ dispose: () => undefined });
  const monaco = {
    KeyMod: { CtrlCmd: 2048, Shift: 1024, Alt: 512, WinCtrl: 256 },
    KeyCode: { Enter: 3, Tab: 2, Escape: 9, KeyM: 43 },
    Range: class {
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
    },
    editor: {
      defineTheme: (name: string, data: ThemeData) => {
        monacoMock.themes.set(name, data);
      },
      remeasureFonts: () => undefined,
      setTheme: () => undefined,
      setModelLanguage: () => undefined,
    },
    languages: {},
  };
  const editor = {
    getValue: () => "",
    setValue: () => undefined,
    getModel: () => null,
    getDomNode: () => null,
    focus: () => undefined,
    hasTextFocus: () => false,
    hasWidgetFocus: () => false,
    layout: () => undefined,
    updateOptions: (options: unknown) => monacoMock.updateOptions(options),
    getOption: () => undefined,
    deltaDecorations: () => [],
    createDecorationsCollection: () => ({ clear: () => undefined, set: () => undefined }),
    revealLineInCenterIfOutsideViewport: () => undefined,
    addCommand: () => null,
    addAction: (action: { id: string; keybindings?: number[]; run: () => unknown }) => {
      const recorded: RecordedAction = {
        id: action.id,
        keybindings: action.keybindings ?? [],
        run: action.run,
        disposed: false,
      };
      monacoMock.actions.push(recorded);
      return {
        dispose: () => {
          recorded.disposed = true;
        },
      };
    },
    onKeyDown: () => disposable(),
    onDidFocusEditorText: (listener: () => void) => {
      monacoMock.focusListeners.push(listener);
      return disposable();
    },
    onDidFocusEditorWidget: (listener: () => void) => {
      monacoMock.focusListeners.push(listener);
      return disposable();
    },
    onDidBlurEditorText: (listener: () => void) => {
      monacoMock.blurListeners.push(listener);
      return disposable();
    },
    onDidBlurEditorWidget: (listener: () => void) => {
      monacoMock.blurListeners.push(listener);
      return disposable();
    },
    onDidChangeModelContent: () => disposable(),
    onDidChangeCursorPosition: () => disposable(),
    onDidChangeCursorSelection: () => disposable(),
    onDidDispose: () => disposable(),
    dispose: () => undefined,
  };
  function MockEditor(props: {
    beforeMount?: (m: unknown) => void;
    onMount?: (e: unknown, m: unknown) => void;
    theme?: string;
  }) {
    useEffect(() => {
      props.beforeMount?.(monaco);
      props.onMount?.(editor, monaco);
    }, []);
    return <div data-testid="mock-editor" data-theme={props.theme} />;
  }
  return { default: MockEditor };
});

import { CodeEditor } from "../components/CodeEditor.tsx";

const HEX_COLOR = /^#[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$/;
const HEX_TOKEN_COLOR = /^#?[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$/;

function setPlatform(platform: string, userAgent: string) {
  Object.defineProperty(window.navigator, "platform", {
    configurable: true,
    get: () => platform,
  });
  Object.defineProperty(window.navigator, "userAgent", {
    configurable: true,
    get: () => userAgent,
  });
}

function useWindows() {
  setPlatform(
    "Win32",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36",
  );
}

function useMac() {
  setPlatform(
    "MacIntel",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36",
  );
}

function renderEditor() {
  return render(<CodeEditor />);
}

function focusEditor() {
  act(() => {
    for (const listener of monacoMock.focusListeners) listener();
  });
}

function blurEditor() {
  act(() => {
    for (const listener of monacoMock.blurListeners) listener();
  });
}

function hintText(): string {
  return (screen.getByTestId("editor-tab-hint").textContent ?? "").replace(/\s+/g, " ").trim();
}

function tabModeAction(binding: number): RecordedAction {
  const action = monacoMock.actions.find(
    (entry) => !entry.disposed && entry.keybindings.includes(binding),
  );
  expect(action, "no editor action is bound to the Tab mode key").toBeDefined();
  return action as RecordedAction;
}

function runAction(action: RecordedAction) {
  act(() => {
    action.run();
  });
}

function lastTabFocusMode(): unknown {
  const calls = monacoMock.updateOptions.mock.calls.filter(
    ([options]) =>
      typeof options === "object" && options !== null && "tabFocusMode" in (options as object),
  );
  expect(calls.length, "updateOptions was never called with tabFocusMode").toBeGreaterThan(0);
  return (calls[calls.length - 1]?.[0] as { tabFocusMode: unknown }).tabFocusMode;
}

beforeEach(() => {
  monacoMock.themes.clear();
  monacoMock.actions = [];
  monacoMock.updateOptions.mockReset();
  monacoMock.focusListeners = [];
  monacoMock.blurListeners = [];
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { ready: Promise.resolve(), load: () => Promise.resolve([]) },
  });
  useWindows();
});

afterEach(() => {
  useWindows();
});

describe("AC-L31 and AC-XE4: editor theme colors", () => {
  it("uses only 6 or 8 digit hex values for every color in every editor theme", () => {
    renderEditor();
    expect(monacoMock.themes.has("codeshare-dark")).toBe(true);
    for (const [name, theme] of monacoMock.themes) {
      for (const [key, value] of Object.entries(theme.colors)) {
        expect(value, `${name} ${key}`).toMatch(HEX_COLOR);
      }
      for (const rule of theme.rules ?? []) {
        if (rule.foreground !== undefined) {
          expect(rule.foreground, `${name} rule ${rule.token}`).toMatch(HEX_TOKEN_COLOR);
        }
        if (rule.background !== undefined) {
          expect(rule.background, `${name} rule ${rule.token}`).toMatch(HEX_TOKEN_COLOR);
        }
      }
    }
  });

  it("derives the selection and the input border from the text color plus alpha 1F", () => {
    renderEditor();
    for (const [name, theme] of monacoMock.themes) {
      const text = theme.colors["editor.foreground"];
      expect(text, `${name} editor.foreground`).toMatch(/^#[0-9A-Fa-f]{6}$/);
      const expected = `${text}1F`.toUpperCase();
      expect(theme.colors["editor.selectionBackground"]?.toUpperCase(), name).toBe(expected);
      expect(theme.colors["input.border"]?.toUpperCase(), name).toBe(expected);
    }
  });

  it("derives the widget borders from the text color plus alpha 0F", () => {
    renderEditor();
    for (const [name, theme] of monacoMock.themes) {
      const text = theme.colors["editor.foreground"] ?? "";
      const expected = `${text}0F`.toUpperCase();
      expect(theme.colors["editorWidget.border"]?.toUpperCase(), name).toBe(expected);
      // The suggest widget falls back to the widget border; if it is set, it follows the rule.
      const suggest = theme.colors["editorSuggestWidget.border"];
      if (suggest !== undefined) expect(suggest.toUpperCase(), name).toBe(expected);
    }
  });

  it("uses #FAFAFA as the dark theme's text color for the translucent colors", () => {
    renderEditor();
    const dark = monacoMock.themes.get("codeshare-dark");
    expect(dark?.colors["editor.foreground"]?.toUpperCase()).toBe("#FAFAFA");
    expect(dark?.colors["editor.selectionBackground"]?.toUpperCase()).toBe("#FAFAFA1F");
    expect(dark?.colors["input.border"]?.toUpperCase()).toBe("#FAFAFA1F");
    expect(dark?.colors["editorWidget.border"]?.toUpperCase()).toBe("#FAFAFA0F");
  });
});

const INDENT_TEXT_OTHER = "Press Ctrl+M to make Tab move focus out of the editor";
const FOCUS_TEXT_OTHER = "Tab moves focus. Press Ctrl+M to make Tab indent.";
const INDENT_TEXT_MAC = "Press Ctrl+Shift+M to make Tab move focus out of the editor";
const FOCUS_TEXT_MAC = "Tab moves focus. Press Ctrl+Shift+M to make Tab indent.";

describe("AC-L32: Tab mode key and hint (Windows and Linux)", () => {
  it("adds an editor action on Ctrl+M", () => {
    renderEditor();
    tabModeAction(OTHER_TAB_BINDING);
  });

  it("switches Tab to move focus and shows the focus text", () => {
    renderEditor();
    focusEditor();
    expect(hintText()).toBe(INDENT_TEXT_OTHER);
    runAction(tabModeAction(OTHER_TAB_BINDING));
    expect(lastTabFocusMode()).toBe(true);
    expect(hintText()).toBe(FOCUS_TEXT_OTHER);
  });

  it("goes back to indenting when the key is pressed again", () => {
    renderEditor();
    focusEditor();
    const action = tabModeAction(OTHER_TAB_BINDING);
    runAction(action);
    runAction(action);
    expect(lastTabFocusMode()).toBe(false);
    expect(hintText()).toBe(INDENT_TEXT_OTHER);
  });

  it("keeps the mode across a blur and a new focus", () => {
    renderEditor();
    focusEditor();
    runAction(tabModeAction(OTHER_TAB_BINDING));
    blurEditor();
    expect(hintText()).toBe("");
    focusEditor();
    expect(hintText()).toBe(FOCUS_TEXT_OTHER);
  });

  it("disposes the Tab mode action on unmount, with Run and Submit", () => {
    const { unmount } = renderEditor();
    const action = tabModeAction(OTHER_TAB_BINDING);
    unmount();
    expect(action.disposed).toBe(true);
    expect(monacoMock.actions.every((entry) => entry.disposed)).toBe(true);
  });
});

describe("AC-L32: Tab mode key and hint on a Mac", () => {
  beforeEach(() => {
    useMac();
  });

  it("adds an editor action on Ctrl+Shift+M", () => {
    renderEditor();
    tabModeAction(MAC_TAB_BINDING);
  });

  it("shows the Mac key in both texts and switches back on a second press", () => {
    renderEditor();
    focusEditor();
    expect(hintText()).toBe(INDENT_TEXT_MAC);
    const action = tabModeAction(MAC_TAB_BINDING);
    runAction(action);
    expect(lastTabFocusMode()).toBe(true);
    expect(hintText()).toBe(FOCUS_TEXT_MAC);
    runAction(action);
    expect(lastTabFocusMode()).toBe(false);
    expect(hintText()).toBe(INDENT_TEXT_MAC);
  });
});

describe("AC-L36: Tab hint position classes", () => {
  function classesOf(element: HTMLElement): string[] {
    return Array.from(element.classList).map((name) =>
      name.replace(/^min-\[768px\]:/, "md:").replace(/^max-\[(767(\.\d+)?|768)px\]:/, "max-md:"),
    );
  }

  it("sits at the top right below 768 px and at the bottom right from 768 px", () => {
    renderEditor();
    focusEditor();
    const classes = classesOf(screen.getByTestId("editor-tab-hint"));
    const has = (pattern: RegExp) => classes.some((name) => pattern.test(name));

    const phoneTop = has(/^max-md:top-(?!auto$)/) || has(/^top-(?!auto$)/);
    const phoneBottomCleared = !has(/^bottom-(?!auto$)/) || has(/^max-md:bottom-auto$/);
    const desktopBottom =
      has(/^md:bottom-(?!auto$)/) || (has(/^bottom-(?!auto$)/) && !has(/^md:bottom-auto$/));
    const desktopTopCleared =
      has(/^md:top-auto$/) || (!has(/^top-(?!auto$)/) && has(/^max-md:top-(?!auto$)/));

    expect(phoneTop, `below 768 px it is placed at the top: ${classes.join(" ")}`).toBe(true);
    expect(
      phoneBottomCleared,
      `below 768 px it isn't held at the bottom: ${classes.join(" ")}`,
    ).toBe(true);
    expect(desktopBottom, `from 768 px it is placed at the bottom: ${classes.join(" ")}`).toBe(
      true,
    );
    expect(desktopTopCleared, `from 768 px it isn't held at the top: ${classes.join(" ")}`).toBe(
      true,
    );
    expect(has(/^(max-md:|md:)?right-/)).toBe(true);
  });
});

import { setTheme } from "../lib/theme.ts";

describe("light editor", () => {
  it("starts in light mode and changes the existing editor in place", () => {
    setTheme("light");
    renderEditor();
    const editor = screen.getByTestId("mock-editor");
    expect(editor).toHaveAttribute("data-theme", "codeshare-light");
    act(() => setTheme("dark"));
    expect(editor).toHaveAttribute("data-theme", "codeshare-dark");
  });

  it("matches the dark map and keeps text legible against white", () => {
    renderEditor();
    const light = monacoMock.themes.get("codeshare-light");
    const dark = monacoMock.themes.get("codeshare-dark");
    if (!light || !dark) throw Error("Both themes must be defined");
    expect(light.base).toBe("vs");
    expect(Object.keys(light.colors).sort()).toEqual(Object.keys(dark.colors).sort());
    expect(light.colors["editor.selectionBackground"]).toBe("#18181B1F");
    const contrast = (hex: string) => {
      const [r, g, b] = Array.from(hex.replace("#", "").match(/../g) ?? [], (value) => {
        const s = Number.parseInt(value, 16) / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 1.05 / (r * 0.2126 + g * 0.7152 + b * 0.0722 + 0.05);
    };
    expect(light.rules).toHaveLength(dark.rules?.length ?? 0);
    for (const rule of light.rules ?? [])
      expect(contrast(rule.foreground ?? ""), rule.token).toBeGreaterThanOrEqual(4.5);
    for (const key of ["editorLineNumber.foreground", "editorLineNumber.activeForeground"])
      expect(contrast(light.colors[key])).toBeGreaterThanOrEqual(3);
  });
});
