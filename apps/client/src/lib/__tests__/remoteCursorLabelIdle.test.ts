import type * as Monaco from "monaco-editor";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { presenceClass, presenceColor } from "../presenceColor.ts";
import { attachRemoteCursors, type PresenceAwareness } from "../remoteCursors.ts";

/*
 * AC-D2: a remote person's name label hides after 3 seconds with no change to
 * that person's cursor or selection, and shows again on their next change. The
 * colored cursor and selection stay visible.
 *
 * Tested at the public boundary `attachRemoteCursors` with a fake Monaco
 * editor. A label counts as hidden when its widget is removed from the editor,
 * or its node is hidden (the `hidden` attribute, `display: none`,
 * `visibility: hidden` or `opacity: 0`), or it has a
 * class token containing "idle" or "hidden".
 */

const IDLE_MS = 3000;

type Handler = () => void;

interface FakeWidget {
  getId(): string;
  getDomNode(): HTMLElement;
}

function createFakeEditor(doc: Y.Doc, ytext: Y.Text) {
  const widgets = new Map<string, FakeWidget>();
  const contentListeners = new Set<Handler>();
  let decorations: Monaco.editor.IModelDeltaDecoration[] = [];
  const calls = { add: 0, remove: 0, layout: 0, decorationsSet: 0 };

  const model = {
    getPositionAt: (offset: number) => ({ lineNumber: 1, column: offset + 1 }),
    getValue: () => ytext.toString(),
  };

  const known: Record<string, unknown> = {
    getModel: () => model,
    createDecorationsCollection: () => ({
      set: (next: Monaco.editor.IModelDeltaDecoration[]) => {
        calls.decorationsSet += 1;
        decorations = next;
      },
      clear: () => {
        decorations = [];
      },
    }),
    addContentWidget: (widget: FakeWidget) => {
      calls.add += 1;
      widgets.set(widget.getId(), widget);
    },
    removeContentWidget: (widget: FakeWidget) => {
      calls.remove += 1;
      widgets.delete(widget.getId());
    },
    layoutContentWidget: () => {
      calls.layout += 1;
    },
    onDidChangeModelContent: (handler: Handler) => {
      contentListeners.add(handler);
      return { dispose: () => contentListeners.delete(handler) };
    },
  };

  // Any other editor API the implementation calls is a no-op that returns a
  // disposable, so the tests only depend on the calls above.
  const editor = new Proxy(known, {
    get(target, prop: string) {
      if (prop in target) return target[prop];
      return () => ({ dispose: () => {} });
    },
  }) as unknown as Monaco.editor.IStandaloneCodeEditor;

  return {
    editor,
    doc,
    widgets,
    calls,
    getDecorations: () => decorations,
    emitContentChange: () => {
      for (const handler of [...contentListeners]) handler();
    },
  };
}

class FakeRange {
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

const fakeMonaco = {
  Range: FakeRange,
  editor: {
    TrackedRangeStickiness: { NeverGrowsWhenTypingAtEdges: 1 },
    ContentWidgetPositionPreference: { EXACT: 0, ABOVE: 1, BELOW: 2 },
  },
} as unknown as typeof Monaco;

function setup() {
  const doc = new Y.Doc();
  const ytext = doc.getText("monaco");
  ytext.insert(0, "abcdefghij");
  const states = new Map<number, Record<string, unknown>>();
  const handlers = new Set<Handler>();
  const awareness: PresenceAwareness = {
    clientID: doc.clientID,
    getStates: () => states,
    on: (_event, handler) => {
      handlers.add(handler);
    },
    off: (_event, handler) => {
      handlers.delete(handler);
    },
  };
  const emit = () => {
    for (const handler of [...handlers]) handler();
  };
  const sel = (anchor: number, head: number) =>
    JSON.parse(
      JSON.stringify({
        anchor: Y.createRelativePositionFromTypeIndex(ytext, anchor),
        head: Y.createRelativePositionFromTypeIndex(ytext, head),
      }),
    ) as unknown;
  /** Sets a remote person's awareness state and fires a change event. */
  const move = (clientId: number, name: string, anchor: number, head: number) => {
    states.set(clientId, {
      name,
      color: presenceColor(name),
      selection: sel(anchor, head),
    });
    emit();
  };
  const fake = createFakeEditor(doc, ytext);
  return { doc, ytext, states, awareness, emit, sel, move, fake, handlers };
}

function findLabel(fake: ReturnType<typeof createFakeEditor>, name: string): HTMLElement | null {
  for (const widget of fake.widgets.values()) {
    const node = widget.getDomNode();
    if (node.textContent === name) return node;
  }
  return null;
}

function isNodeHidden(node: HTMLElement): boolean {
  if (node.hidden || node.hasAttribute("hidden")) return true;
  const { style } = node;
  if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
    return true;
  }
  return [...node.classList].some((token) => /idle|hidden/i.test(token));
}

function isLabelShown(fake: ReturnType<typeof createFakeEditor>, name: string): boolean {
  const node = findLabel(fake, name);
  return node !== null && !isNodeHidden(node);
}

function cursorDecorations(fake: ReturnType<typeof createFakeEditor>, colorClass: string) {
  return fake
    .getDecorations()
    .filter(
      (d) =>
        typeof d.options.beforeContentClassName === "string" &&
        d.options.beforeContentClassName.split(/\s+/).includes("remote-cursor") &&
        d.options.beforeContentClassName.split(/\s+/).includes(colorClass),
    );
}

function selectionDecorations(fake: ReturnType<typeof createFakeEditor>, colorClass: string) {
  return fake
    .getDecorations()
    .filter(
      (d) =>
        typeof d.options.className === "string" &&
        d.options.className.split(/\s+/).includes("remote-selection") &&
        d.options.className.split(/\s+/).includes(colorClass),
    );
}

const ALEX = 101;
const BLAIR = 202;

describe("remote cursor name label hides while the person is idle (AC-D2)", () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
        "Date",
        "performance",
        "requestAnimationFrame",
        "cancelAnimationFrame",
      ],
    });
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("shows the label on first sight and hides it after 3 seconds with no change", () => {
    const { awareness, move, fake, ytext, doc } = setup();
    move(ALEX, "Alex", 2, 2);
    const cleanup = attachRemoteCursors(fake.editor, fakeMonaco, awareness, ytext, doc);

    expect(isLabelShown(fake, "Alex")).toBe(true);
    vi.advanceTimersByTime(IDLE_MS - 100);
    expect(isLabelShown(fake, "Alex")).toBe(true);
    vi.advanceTimersByTime(200);
    expect(isLabelShown(fake, "Alex")).toBe(false);

    cleanup();
  });

  it("hides the label 3 seconds after a person who arrives later stops moving", () => {
    const { awareness, move, fake, ytext, doc } = setup();
    const cleanup = attachRemoteCursors(fake.editor, fakeMonaco, awareness, ytext, doc);

    vi.advanceTimersByTime(10_000);
    move(ALEX, "Alex", 4, 4);
    expect(isLabelShown(fake, "Alex")).toBe(true);
    vi.advanceTimersByTime(IDLE_MS - 100);
    expect(isLabelShown(fake, "Alex")).toBe(true);
    vi.advanceTimersByTime(200);
    expect(isLabelShown(fake, "Alex")).toBe(false);

    cleanup();
  });

  it("keeps the colored cursor and selection visible after the label hides", () => {
    const { awareness, move, fake, ytext, doc } = setup();
    move(ALEX, "Alex", 1, 5);
    const cleanup = attachRemoteCursors(fake.editor, fakeMonaco, awareness, ytext, doc);
    const colorClass = presenceClass(presenceColor("Alex"));

    vi.advanceTimersByTime(IDLE_MS + 100);
    expect(isLabelShown(fake, "Alex")).toBe(false);
    expect(cursorDecorations(fake, colorClass)).toHaveLength(1);
    expect(selectionDecorations(fake, colorClass)).toHaveLength(1);

    cleanup();
  });

  it("shows the label again when the cursor moves, and restarts the 3 second wait", () => {
    const { awareness, move, fake, ytext, doc } = setup();
    move(ALEX, "Alex", 2, 2);
    const cleanup = attachRemoteCursors(fake.editor, fakeMonaco, awareness, ytext, doc);

    vi.advanceTimersByTime(IDLE_MS + 100);
    expect(isLabelShown(fake, "Alex")).toBe(false);

    move(ALEX, "Alex", 6, 6);
    expect(isLabelShown(fake, "Alex")).toBe(true);
    vi.advanceTimersByTime(IDLE_MS - 100);
    expect(isLabelShown(fake, "Alex")).toBe(true);
    vi.advanceTimersByTime(200);
    expect(isLabelShown(fake, "Alex")).toBe(false);

    cleanup();
  });

  it("treats a selection change with the same cursor position as a change", () => {
    const { awareness, move, fake, ytext, doc } = setup();
    move(ALEX, "Alex", 3, 3);
    const cleanup = attachRemoteCursors(fake.editor, fakeMonaco, awareness, ytext, doc);

    vi.advanceTimersByTime(IDLE_MS + 100);
    expect(isLabelShown(fake, "Alex")).toBe(false);

    // The head stays at 3, the anchor moves: a new selection.
    move(ALEX, "Alex", 0, 3);
    expect(isLabelShown(fake, "Alex")).toBe(true);

    cleanup();
  });

  it("keeps a moving cursor's label shown past 3 seconds in total", () => {
    const { awareness, move, fake, ytext, doc } = setup();
    move(ALEX, "Alex", 0, 0);
    const cleanup = attachRemoteCursors(fake.editor, fakeMonaco, awareness, ytext, doc);

    for (let i = 1; i <= 5; i += 1) {
      vi.advanceTimersByTime(2000);
      move(ALEX, "Alex", i, i);
      expect(isLabelShown(fake, "Alex")).toBe(true);
    }
    vi.advanceTimersByTime(IDLE_MS + 100);
    expect(isLabelShown(fake, "Alex")).toBe(false);

    cleanup();
  });

  it("times each person separately: another person's change does not keep a label shown", () => {
    const { awareness, move, fake, ytext, doc } = setup();
    move(ALEX, "Alex", 1, 1);
    const cleanup = attachRemoteCursors(fake.editor, fakeMonaco, awareness, ytext, doc);

    vi.advanceTimersByTime(2000);
    move(BLAIR, "Blair", 7, 7);
    expect(isLabelShown(fake, "Alex")).toBe(true);
    expect(isLabelShown(fake, "Blair")).toBe(true);

    vi.advanceTimersByTime(1100);
    expect(isLabelShown(fake, "Alex")).toBe(false);
    expect(isLabelShown(fake, "Blair")).toBe(true);

    vi.advanceTimersByTime(2000);
    expect(isLabelShown(fake, "Blair")).toBe(false);

    cleanup();
  });

  it("does not show the label again for an awareness update or an edit that leaves the cursor and selection unchanged", () => {
    const { awareness, move, emit, fake, ytext, doc } = setup();
    move(ALEX, "Alex", 2, 4);
    const cleanup = attachRemoteCursors(fake.editor, fakeMonaco, awareness, ytext, doc);

    vi.advanceTimersByTime(IDLE_MS + 100);
    expect(isLabelShown(fake, "Alex")).toBe(false);

    // Same state sent again (for example a renewal), as a new object.
    move(ALEX, "Alex", 2, 4);
    expect(isLabelShown(fake, "Alex")).toBe(false);

    // A change event with no state change at all.
    emit();
    expect(isLabelShown(fake, "Alex")).toBe(false);

    // A local edit after Alex's selection leaves it where it was.
    ytext.insert(ytext.length, "xyz");
    fake.emitContentChange();
    expect(isLabelShown(fake, "Alex")).toBe(false);

    cleanup();
  });

  it("renders the name as a single text node when the label shows again (R-11)", () => {
    const name = "<b>Al</b>&amp;";
    const { awareness, move, fake, ytext, doc } = setup();
    move(ALEX, name, 2, 2);
    const cleanup = attachRemoteCursors(fake.editor, fakeMonaco, awareness, ytext, doc);

    vi.advanceTimersByTime(IDLE_MS + 100);
    expect(isLabelShown(fake, name)).toBe(false);

    move(ALEX, name, 5, 5);
    expect(isLabelShown(fake, name)).toBe(true);
    const node = findLabel(fake, name);
    expect(node).not.toBeNull();
    expect(node?.children).toHaveLength(0);
    expect(node?.textContent).toBe(name);
    expect(node?.querySelector("b")).toBeNull();
    expect(node?.innerHTML).not.toContain("<b>");

    cleanup();
  });

  it("never shows a label for a presence state that fails validation, even when it changes (R-11)", () => {
    const { awareness, states, emit, sel, move, fake, ytext, doc } = setup();
    move(ALEX, "Alex", 1, 1);
    const cleanup = attachRemoteCursors(fake.editor, fakeMonaco, awareness, ytext, doc);

    vi.advanceTimersByTime(IDLE_MS + 100);
    expect(isLabelShown(fake, "Alex")).toBe(false);

    states.set(BLAIR, { name: "Blair", color: "red", selection: sel(3, 3) });
    emit();
    states.set(BLAIR, { name: "Blair", color: "red", selection: sel(6, 6) });
    emit();
    expect(findLabel(fake, "Blair")).toBeNull();
    expect(isLabelShown(fake, "Alex")).toBe(false);

    cleanup();
  });

  it("clears the person's timer when they leave, and starts fresh when they come back", () => {
    const { awareness, states, emit, move, fake, ytext, doc } = setup();
    move(ALEX, "Alex", 2, 2);
    const cleanup = attachRemoteCursors(fake.editor, fakeMonaco, awareness, ytext, doc);

    vi.advanceTimersByTime(IDLE_MS + 100);
    expect(isLabelShown(fake, "Alex")).toBe(false);

    move(ALEX, "Alex", 3, 3);
    expect(isLabelShown(fake, "Alex")).toBe(true);

    states.delete(ALEX);
    emit();
    expect(findLabel(fake, "Alex")).toBeNull();
    expect(vi.getTimerCount()).toBe(0);

    const before = { ...fake.calls };
    vi.advanceTimersByTime(IDLE_MS * 2);
    expect(fake.calls.add).toBe(before.add);
    expect(fake.calls.layout).toBe(before.layout);
    expect(findLabel(fake, "Alex")).toBeNull();

    move(ALEX, "Alex", 4, 4);
    expect(isLabelShown(fake, "Alex")).toBe(true);
    vi.advanceTimersByTime(IDLE_MS - 100);
    expect(isLabelShown(fake, "Alex")).toBe(true);
    vi.advanceTimersByTime(200);
    expect(isLabelShown(fake, "Alex")).toBe(false);

    cleanup();
  });

  it("clears every timer when the editor unmounts", () => {
    const { awareness, move, fake, ytext, doc, handlers } = setup();
    move(ALEX, "Alex", 2, 2);
    const cleanup = attachRemoteCursors(fake.editor, fakeMonaco, awareness, ytext, doc);

    vi.advanceTimersByTime(IDLE_MS + 100);
    expect(isLabelShown(fake, "Alex")).toBe(false);

    move(ALEX, "Alex", 5, 5);
    move(BLAIR, "Blair", 8, 8);
    expect(isLabelShown(fake, "Alex")).toBe(true);

    cleanup();
    expect(vi.getTimerCount()).toBe(0);
    expect(handlers.size).toBe(0);
    expect(fake.widgets.size).toBe(0);

    const before = { ...fake.calls };
    vi.advanceTimersByTime(IDLE_MS * 2);
    expect(fake.calls).toEqual(before);
  });
});
