// Acceptance tests for longrun ux-fixes task t09-cursors (AC-F1, R-9, R-11).
//
// CodeEditor draws each remote person's cursor and selection from the Yjs
// awareness state, in that person's palette color, with their display name as
// a DOM text label. Awareness states use the y-monaco wire format for the
// selection (`selection: { anchor, head }` as Yjs relative positions) plus the
// `name` and `color` fields that YjsProvider sets.
//
// Monaco is mocked, so this test observes the 2 ways the editor can draw:
// - decorations (`deltaDecorations` or `createDecorationsCollection`), for the
//   colored selection and cursor. The person's color shows as the palette
//   token's id (the token name without `--color-`, e.g. `presence-3`) in one
//   of the decoration's class names.
// - DOM nodes (content/overlay widgets, or React elements in the editor
//   container), for the name label. The label or one of its ancestors
//   references the same color id (in a class, style or data attribute).

import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";

// --- Monaco mock -----------------------------------------------------------

interface RangeLike {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}

interface DecorationLike {
  range: RangeLike;
  options: Record<string, unknown>;
}

interface WidgetLike {
  getId?: () => string;
  getDomNode: () => HTMLElement;
}

const editorHarness = vi.hoisted(() => ({
  createModel: null as null | (() => unknown),
  editor: null as null | Record<string, unknown>,
  monaco: null as null | Record<string, unknown>,
}));

vi.mock("y-monaco", () => ({
  MonacoBinding: vi.fn(function MockMonacoBinding() {
    return { destroy: vi.fn() };
  }),
}));

vi.mock("../lib/monacoEnvironment.ts", () => ({}));

vi.mock("@monaco-editor/react", async () => {
  const React = await import("react");
  return {
    default: (props: {
      onMount?: (editor: unknown, monaco: unknown) => void;
      beforeMount?: (monaco: unknown) => void;
    }) => {
      const { onMount, beforeMount } = props;
      React.useEffect(() => {
        if (!editorHarness.editor || !editorHarness.monaco) return;
        beforeMount?.(editorHarness.monaco);
        onMount?.(editorHarness.editor, editorHarness.monaco);
      }, [onMount, beforeMount]);
      return React.createElement("div", { "data-testid": "mock-editor" });
    },
  };
});

const mockYjsContext = vi.hoisted(() => ({
  doc: null as unknown,
  provider: null as unknown,
}));

vi.mock("../providers/YjsProvider.tsx", () => ({
  useYjsContext: () => mockYjsContext,
}));

import { CodeEditor } from "../components/CodeEditor.tsx";
import { PRESENCE_COLORS, presenceColor } from "../lib/presenceColor.ts";

// --- Fakes -----------------------------------------------------------------

class FakeRange implements RangeLike {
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
  isEmpty() {
    return this.startLineNumber === this.endLineNumber && this.startColumn === this.endColumn;
  }
  getStartPosition() {
    return { lineNumber: this.startLineNumber, column: this.startColumn };
  }
  getEndPosition() {
    return { lineNumber: this.endLineNumber, column: this.endColumn };
  }
}

const disposable = () => ({ dispose: () => {} });

function withFallback<T extends Record<string, unknown>>(target: T): T {
  return new Proxy(target, {
    get(obj, prop, receiver) {
      if (prop in obj || typeof prop === "symbol") return Reflect.get(obj, prop, receiver);
      if (prop === "then") return undefined;
      const fallback = vi.fn(() => disposable());
      Reflect.set(obj, prop, fallback);
      return fallback;
    },
  });
}

function createModel(getText: () => string) {
  const lines = () => getText().split("\n");
  return withFallback({
    getValue: () => getText(),
    getLineCount: () => lines().length,
    getLineContent: (line: number) => lines()[line - 1] ?? "",
    getLineMaxColumn: (line: number) => (lines()[line - 1] ?? "").length + 1,
    getPositionAt: (offset: number) => {
      const text = getText();
      const clamped = Math.max(0, Math.min(offset, text.length));
      const before = text.slice(0, clamped).split("\n");
      return { lineNumber: before.length, column: (before[before.length - 1]?.length ?? 0) + 1 };
    },
    getOffsetAt: (pos: { lineNumber: number; column: number }) => {
      const all = lines();
      let offset = 0;
      for (let i = 0; i < pos.lineNumber - 1; i += 1) offset += (all[i]?.length ?? 0) + 1;
      return offset + pos.column - 1;
    },
    setValue: vi.fn(),
    onDidChangeContent: vi.fn(() => disposable()),
    onWillDispose: vi.fn(() => disposable()),
    deltaDecorations: vi.fn((_old: string[], next: DecorationLike[]) =>
      next.map((_, i) => `m${i}`),
    ),
  });
}

interface EditorState {
  decorations: Map<string, DecorationLike>;
  collections: Set<{ items: DecorationLike[] }>;
  widgetHost: HTMLDivElement;
  widgets: Map<string, HTMLElement>;
}

let editorState: EditorState;
let nextDecorationId = 0;

function createEditor(model: unknown) {
  const widgetHost = document.createElement("div");
  widgetHost.setAttribute("data-testid", "monaco-widget-host");
  document.body.appendChild(widgetHost);
  editorState = {
    decorations: new Map(),
    collections: new Set(),
    widgetHost,
    widgets: new Map(),
  };

  const widgetKey = (widget: WidgetLike) => widget.getId?.() ?? String(Math.random());
  const addWidget = (widget: WidgetLike) => {
    const key = widgetKey(widget);
    const node = widget.getDomNode();
    editorState.widgets.get(key)?.remove();
    editorState.widgets.set(key, node);
    widgetHost.appendChild(node);
  };
  const removeWidget = (widget: WidgetLike) => {
    const key = widget.getId?.();
    if (key && editorState.widgets.has(key)) {
      editorState.widgets.get(key)?.remove();
      editorState.widgets.delete(key);
      return;
    }
    widget.getDomNode().remove();
  };

  return withFallback({
    getModel: () => model,
    getValue: () => "",
    setValue: vi.fn(),
    layout: vi.fn(),
    focus: vi.fn(),
    getDomNode: () => widgetHost,
    getOption: vi.fn(() => 19),
    getPosition: () => ({ lineNumber: 1, column: 1 }),
    getSelection: () => new FakeRange(1, 1, 1, 1),
    getScrolledVisiblePosition: () => ({ top: 0, left: 0, height: 19 }),
    getTopForLineNumber: () => 0,
    getScrollTop: () => 0,
    getScrollLeft: () => 0,
    revealLineInCenterIfOutsideViewport: vi.fn(),
    deltaDecorations: (oldIds: string[], next: DecorationLike[]) => {
      for (const id of oldIds) editorState.decorations.delete(id);
      return next.map((decoration) => {
        const id = `d${nextDecorationId++}`;
        editorState.decorations.set(id, decoration);
        return id;
      });
    },
    createDecorationsCollection: (initial: DecorationLike[] = []) => {
      const collection = { items: [...initial] };
      editorState.collections.add(collection);
      return {
        set: (next: DecorationLike[]) => {
          collection.items = [...next];
          return next.map((_, i) => `c${i}`);
        },
        append: (next: DecorationLike[]) => {
          collection.items = [...collection.items, ...next];
          return next.map((_, i) => `c${i}`);
        },
        clear: () => {
          collection.items = [];
        },
        getRanges: () => collection.items.map((item) => item.range),
        has: () => false,
        get length() {
          return collection.items.length;
        },
      };
    },
    addContentWidget: addWidget,
    layoutContentWidget: vi.fn(),
    removeContentWidget: removeWidget,
    addOverlayWidget: addWidget,
    layoutOverlayWidget: vi.fn(),
    removeOverlayWidget: removeWidget,
    onDidChangeCursorSelection: vi.fn(() => disposable()),
    onDidChangeCursorPosition: vi.fn(() => disposable()),
    onDidScrollChange: vi.fn(() => disposable()),
    onDidLayoutChange: vi.fn(() => disposable()),
    onDidChangeModelContent: vi.fn(() => disposable()),
    onDidFocusEditorText: vi.fn(() => disposable()),
    onDidBlurEditorText: vi.fn(() => disposable()),
    onKeyDown: vi.fn(() => disposable()),
    addCommand: vi.fn(),
    addAction: vi.fn(() => disposable()),
  });
}

function createMonaco() {
  return withFallback({
    Range: FakeRange,
    Selection: FakeRange,
    KeyMod: { CtrlCmd: 2048, Shift: 1024, Alt: 512, WinCtrl: 256 },
    KeyCode: { Enter: 3, Tab: 2, Escape: 9, KeyM: 43 },
    SelectionDirection: { LTR: 0, RTL: 1 },
    editor: withFallback({
      defineTheme: vi.fn(),
      remeasureFonts: vi.fn(),
      ContentWidgetPositionPreference: { EXACT: 0, ABOVE: 1, BELOW: 2 },
      OverlayWidgetPositionPreference: {
        TOP_RIGHT_CORNER: 0,
        BOTTOM_RIGHT_CORNER: 1,
        TOP_CENTER: 2,
      },
      TrackedRangeStickiness: {
        AlwaysGrowsWhenTypingAtEdges: 0,
        NeverGrowsWhenTypingAtEdges: 1,
        GrowsOnlyWhenTypingBefore: 2,
        GrowsOnlyWhenTypingAfter: 3,
      },
    }),
  });
}

type AwarenessState = Record<string, unknown>;

class FakeAwareness {
  private states = new Map<number, AwarenessState>();
  private listeners = new Map<string, Set<(...args: unknown[]) => void>>();

  clientID: number;

  constructor(clientID: number) {
    this.clientID = clientID;
    this.states.set(clientID, {});
  }

  getStates() {
    return this.states;
  }

  getLocalState() {
    return this.states.get(this.clientID) ?? null;
  }

  setLocalState(state: AwarenessState | null) {
    if (state === null) this.states.delete(this.clientID);
    else this.states.set(this.clientID, state);
    this.emit({ added: [], updated: [this.clientID], removed: [] }, "local");
  }

  setLocalStateField(field: string, value: unknown) {
    const current = this.getLocalState() ?? {};
    this.setLocalState({ ...current, [field]: value });
  }

  on(event: string, handler: (...args: unknown[]) => void) {
    const set = this.listeners.get(event) ?? new Set();
    set.add(handler);
    this.listeners.set(event, set);
  }

  off(event: string, handler: (...args: unknown[]) => void) {
    this.listeners.get(event)?.delete(handler);
  }

  listenerCount() {
    let count = 0;
    for (const set of this.listeners.values()) count += set.size;
    return count;
  }

  /** Simulates an awareness update received from another client. */
  setRemote(clientID: number, state: AwarenessState | null) {
    const existed = this.states.has(clientID);
    if (state === null) this.states.delete(clientID);
    else this.states.set(clientID, state);
    const change = {
      added: !existed && state ? [clientID] : [],
      updated: existed && state ? [clientID] : [],
      removed: existed && !state ? [clientID] : [],
    };
    this.emit(change, "remote");
  }

  private emit(change: unknown, origin: unknown) {
    for (const event of ["change", "update"]) {
      for (const handler of this.listeners.get(event) ?? []) handler(change, origin);
    }
  }
}

// --- Test setup ------------------------------------------------------------

const SOURCE = "def solve(nums):\n    return nums\n";

let doc: Y.Doc;
let ytext: Y.Text;
let awareness: FakeAwareness;

function colorId(token: string): string {
  return token.replace(/^--color-/, "");
}

function selection(anchor: number, head: number) {
  return {
    anchor: Y.createRelativePositionFromTypeIndex(ytext, anchor),
    head: Y.createRelativePositionFromTypeIndex(ytext, head),
  };
}

function remoteState(name: unknown, anchor: number, head: number, color?: unknown): AwarenessState {
  return {
    name,
    color: color === undefined && typeof name === "string" ? presenceColor(name) : color,
    selection: selection(anchor, head),
  };
}

function currentDecorations(): DecorationLike[] {
  const fromCollections = [...editorState.collections].flatMap((c) => c.items);
  return [...editorState.decorations.values(), ...fromCollections];
}

function decorationClasses(decoration: DecorationLike): string {
  const o = decoration.options;
  const injected = (key: string) => {
    const value = o[key] as { inlineClassName?: unknown } | undefined;
    return typeof value?.inlineClassName === "string" ? value.inlineClassName : "";
  };
  return [
    o.className,
    o.inlineClassName,
    o.beforeContentClassName,
    o.afterContentClassName,
    o.linesDecorationsClassName,
    o.marginClassName,
    injected("before"),
    injected("after"),
  ]
    .filter((value): value is string => typeof value === "string")
    .join(" ");
}

function decorationInjectedText(decoration: DecorationLike): string[] {
  const o = decoration.options;
  return ["before", "after"]
    .map((key) => (o[key] as { content?: unknown } | undefined)?.content)
    .filter((value): value is string => typeof value === "string");
}

function decorationsWithColor(token: string): DecorationLike[] {
  const id = colorId(token);
  return currentDecorations().filter((d) =>
    decorationClasses(d)
      .split(/\s+/)
      .some((c) => c.includes(id)),
  );
}

function sameRange(a: RangeLike, b: RangeLike): boolean {
  return (
    a.startLineNumber === b.startLineNumber &&
    a.startColumn === b.startColumn &&
    a.endLineNumber === b.endLineNumber &&
    a.endColumn === b.endColumn
  );
}

/** Leaf elements whose own text is exactly `name`. */
function labelElements(name: string): HTMLElement[] {
  return [...document.body.querySelectorAll<HTMLElement>("*")].filter(
    (el) =>
      el.textContent?.trim() === name &&
      ![...el.children].some((child) => child.textContent?.trim() === name),
  );
}

function hasLabel(name: string): boolean {
  if (labelElements(name).length > 0) return true;
  return currentDecorations().some((d) => decorationInjectedText(d).some((t) => t.trim() === name));
}

function labelReferencesColor(name: string, token: string): boolean {
  const id = colorId(token);
  for (const label of labelElements(name)) {
    let el: HTMLElement | null = label;
    while (el && el !== document.body) {
      const attrs = [...el.attributes].map((attr) => attr.value).join(" ");
      if (attrs.includes(id)) return true;
      el = el.parentElement;
    }
  }
  return currentDecorations().some(
    (d) =>
      decorationInjectedText(d).some((t) => t.trim() === name) && decorationClasses(d).includes(id),
  );
}

async function renderEditor() {
  const model = createModel(() => ytext.toString());
  editorHarness.editor = createEditor(model);
  editorHarness.monaco = createMonaco();
  mockYjsContext.doc = doc;
  mockYjsContext.provider = { awareness, doc };
  const result = render(<CodeEditor />);
  await act(async () => {
    await Promise.resolve();
  });
  return result;
}

beforeEach(() => {
  doc = new Y.Doc();
  ytext = doc.getText("monaco");
  ytext.insert(0, SOURCE);
  awareness = new FakeAwareness(doc.clientID);
  awareness.setLocalState({ name: "Me Myself", color: presenceColor("Me Myself") });
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { ready: Promise.resolve() },
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  editorState?.widgetHost.remove();
  mockYjsContext.doc = null;
  mockYjsContext.provider = null;
  editorHarness.editor = null;
  editorHarness.monaco = null;
  doc.destroy();
});

const REMOTE_A = 900001;
const REMOTE_B = 900002;
const REMOTE_C = 900003;

// "solve" is offsets 4..9 on line 1, so the selection is line 1, columns 5..10.
const SOLVE_RANGE: RangeLike = {
  startLineNumber: 1,
  startColumn: 5,
  endLineNumber: 1,
  endColumn: 10,
};

describe("CodeEditor remote presence", () => {
  it("draws a remote selection in that person's color", async () => {
    awareness.setRemote(REMOTE_A, remoteState("Alex", 4, 9));
    await renderEditor();

    const token = presenceColor("Alex");
    await waitFor(() => {
      const colored = decorationsWithColor(token);
      expect(colored.some((d) => sameRange(d.range, SOLVE_RANGE))).toBe(true);
    });
  });

  it("shows the remote person's display name as a text label in their color", async () => {
    awareness.setRemote(REMOTE_A, remoteState("Alex", 4, 9));
    await renderEditor();

    await waitFor(() => {
      expect(hasLabel("Alex")).toBe(true);
    });
    expect(labelReferencesColor("Alex", presenceColor("Alex"))).toBe(true);
  });

  it("draws a remote cursor with no selection in that person's color", async () => {
    // Offset 21 is line 2, column 5 (the start of "return").
    awareness.setRemote(REMOTE_A, remoteState("Blair", 21, 21));
    await renderEditor();

    const token = presenceColor("Blair");
    await waitFor(() => {
      const colored = decorationsWithColor(token);
      expect(
        colored.some(
          (d) =>
            (d.range.startLineNumber === 2 && d.range.startColumn === 5) ||
            (d.range.endLineNumber === 2 && d.range.endColumn === 5),
        ),
      ).toBe(true);
      expect(hasLabel("Blair")).toBe(true);
    });
  });

  it("draws a selection made right to left", async () => {
    awareness.setRemote(REMOTE_A, remoteState("Alex", 9, 4));
    await renderEditor();

    await waitFor(() => {
      expect(
        decorationsWithColor(presenceColor("Alex")).some((d) => sameRange(d.range, SOLVE_RANGE)),
      ).toBe(true);
    });
  });

  it("does not draw the local user's own cursor or name", async () => {
    awareness.setLocalState({
      name: "Me Myself",
      color: presenceColor("Me Myself"),
      selection: selection(4, 9),
    });
    awareness.setRemote(REMOTE_A, remoteState("Alex", 21, 21));
    await renderEditor();

    await waitFor(() => {
      expect(hasLabel("Alex")).toBe(true);
    });
    expect(hasLabel("Me Myself")).toBe(false);
  });

  it("shows each remote person with their own name", async () => {
    awareness.setRemote(REMOTE_A, remoteState("Alex", 4, 9));
    awareness.setRemote(REMOTE_B, remoteState("Blair", 21, 21));
    await renderEditor();

    await waitFor(() => {
      expect(hasLabel("Alex")).toBe(true);
      expect(hasLabel("Blair")).toBe(true);
    });
    expect(labelReferencesColor("Blair", presenceColor("Blair"))).toBe(true);
    expect(decorationsWithColor(presenceColor("Blair")).length).toBeGreaterThan(0);
  });

  it("uses the same color for the same name", async () => {
    awareness.setRemote(REMOTE_A, remoteState("Alex", 4, 9));
    awareness.setRemote(REMOTE_B, remoteState("Alex", 21, 21));
    await renderEditor();

    const token = presenceColor("Alex");
    await waitFor(() => {
      const colored = decorationsWithColor(token);
      expect(colored.some((d) => sameRange(d.range, SOLVE_RANGE))).toBe(true);
      expect(
        colored.some(
          (d) =>
            (d.range.startLineNumber === 2 && d.range.startColumn === 5) ||
            (d.range.endLineNumber === 2 && d.range.endColumn === 5),
        ),
      ).toBe(true);
    });
  });

  it("follows awareness changes after mount: a new cursor appears and a departed one goes", async () => {
    await renderEditor();
    expect(hasLabel("Casey")).toBe(false);

    act(() => {
      awareness.setRemote(REMOTE_C, remoteState("Casey", 4, 9));
    });
    await waitFor(() => {
      expect(hasLabel("Casey")).toBe(true);
      expect(
        decorationsWithColor(presenceColor("Casey")).some((d) => sameRange(d.range, SOLVE_RANGE)),
      ).toBe(true);
    });

    act(() => {
      awareness.setRemote(REMOTE_C, remoteState("Casey", 21, 21));
    });
    await waitFor(() => {
      expect(
        decorationsWithColor(presenceColor("Casey")).some((d) => sameRange(d.range, SOLVE_RANGE)),
      ).toBe(false);
      expect(hasLabel("Casey")).toBe(true);
    });

    act(() => {
      awareness.setRemote(REMOTE_C, null);
    });
    await waitFor(() => {
      expect(hasLabel("Casey")).toBe(false);
      expect(decorationsWithColor(presenceColor("Casey"))).toHaveLength(0);
    });
  });

  it("removes remote cursors and stops listening when the editor unmounts", async () => {
    awareness.setRemote(REMOTE_A, remoteState("Alex", 4, 9));
    const { unmount } = await renderEditor();
    await waitFor(() => {
      expect(hasLabel("Alex")).toBe(true);
    });

    unmount();

    expect(labelElements("Alex")).toHaveLength(0);
    expect(awareness.listenerCount()).toBe(0);
  });
});

describe("CodeEditor remote presence validation (R-11)", () => {
  it("renders a name that looks like markup as plain text, never as HTML", async () => {
    const name = "<img src=x onerror=alert(1)>";
    awareness.setRemote(REMOTE_A, remoteState(name, 4, 9));
    await renderEditor();

    await waitFor(() => {
      expect(labelElements(name).length).toBeGreaterThan(0);
    });
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getAllByText(name).length).toBeGreaterThan(0);
  });

  it("never puts a display name inside generated CSS or class names", async () => {
    const name = "Bo}body{display:none";
    awareness.setRemote(REMOTE_A, remoteState(name, 4, 9));
    await renderEditor();

    await waitFor(() => {
      expect(hasLabel(name)).toBe(true);
    });
    for (const style of document.querySelectorAll("style")) {
      expect(style.textContent ?? "").not.toContain("Bo}body");
    }
    for (const el of document.querySelectorAll<HTMLElement>("[style]")) {
      expect(el.getAttribute("style") ?? "").not.toContain("Bo}body");
    }
    for (const decoration of currentDecorations()) {
      expect(decorationClasses(decoration)).not.toContain("Bo}body");
    }
  });

  it("ignores a name that breaks the display name rules", async () => {
    const tooLong = "N".repeat(31);
    awareness.setRemote(REMOTE_A, remoteState(tooLong, 4, 9, presenceColor("Alex")));
    awareness.setRemote(REMOTE_B, remoteState("   ", 4, 9, presenceColor("Alex")));
    awareness.setRemote(REMOTE_C, remoteState(42, 4, 9, presenceColor("Alex")));
    awareness.setRemote(900004, remoteState("Dana", 21, 21));
    await renderEditor();

    await waitFor(() => {
      expect(hasLabel("Dana")).toBe(true);
    });
    expect(document.body.textContent ?? "").not.toContain(tooLong);
    expect(hasLabel("42")).toBe(false);
    for (const decoration of currentDecorations()) {
      expect(decorationInjectedText(decoration).join(" ")).not.toContain(tooLong);
    }
  });

  it("never uses a color that is not in the fixed palette", async () => {
    const hostileColors = ["#ff0000", "url(javascript:alert(1))", "red;background:url(x)"];
    hostileColors.forEach((color, i) => {
      awareness.setRemote(REMOTE_A + 10 + i, remoteState(`Eve ${i}`, 4, 9, color));
    });
    awareness.setRemote(REMOTE_A, remoteState("Alex", 21, 21));
    await renderEditor();

    await waitFor(() => {
      expect(hasLabel("Alex")).toBe(true);
    });

    const html = document.documentElement.outerHTML;
    const decorationText = JSON.stringify(currentDecorations().map((d) => d.options));
    for (const color of hostileColors) {
      expect(html).not.toContain(color);
      expect(decorationText).not.toContain(color);
    }
    expect(html).not.toContain("#ff0000");
    expect(html).not.toContain("javascript:");
  });

  it("ignores awareness states with a malformed selection", async () => {
    awareness.setRemote(REMOTE_B, {
      name: "Broken",
      color: presenceColor("Broken"),
      selection: "nope",
    });
    awareness.setRemote(REMOTE_C, {
      name: "Partial",
      color: presenceColor("Partial"),
      selection: { anchor: null, head: 3 },
    });
    awareness.setRemote(REMOTE_A, remoteState("Alex", 4, 9));
    await renderEditor();

    await waitFor(() => {
      expect(hasLabel("Alex")).toBe(true);
    });
    expect(
      decorationsWithColor(presenceColor("Alex")).some((d) => sameRange(d.range, SOLVE_RANGE)),
    ).toBe(true);
  });

  it("only uses palette colors for every drawn cursor", async () => {
    awareness.setRemote(REMOTE_A, remoteState("Alex", 4, 9));
    awareness.setRemote(REMOTE_B, remoteState("Blair", 21, 21));
    await renderEditor();

    await waitFor(() => {
      expect(hasLabel("Alex")).toBe(true);
      expect(hasLabel("Blair")).toBe(true);
    });
    const ids = PRESENCE_COLORS.map(colorId);
    const colored = currentDecorations().filter((d) => /presence-/.test(decorationClasses(d)));
    expect(colored.length).toBeGreaterThan(0);
    for (const decoration of colored) {
      const classes = decorationClasses(decoration);
      expect(ids.some((id) => classes.includes(id))).toBe(true);
    }
  });
});
