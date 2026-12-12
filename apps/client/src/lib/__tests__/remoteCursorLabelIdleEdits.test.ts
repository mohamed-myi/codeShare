import type * as Monaco from "monaco-editor";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { presenceColor } from "../presenceColor.ts";
import { attachRemoteCursors, LABEL_IDLE_MS, type PresenceAwareness } from "../remoteCursors.ts";

function setup() {
  const doc = new Y.Doc();
  const ytext = doc.getText("monaco");
  ytext.insert(0, "abcdefghij");
  const states = new Map<number, Record<string, unknown>>();
  const handlers = new Set<() => void>();
  const contentListeners = new Set<() => void>();
  const nodes = new Map<string, HTMLElement>();
  const awareness: PresenceAwareness = {
    clientID: doc.clientID,
    getStates: () => states,
    on: (_event, handler) => handlers.add(handler),
    off: (_event, handler) => handlers.delete(handler),
  };
  const known: Record<string, unknown> = {
    getModel: () => ({
      getPositionAt: (offset: number) => ({ lineNumber: 1, column: offset + 1 }),
    }),
    createDecorationsCollection: () => ({ set: () => {}, clear: () => {} }),
    addContentWidget: (w: Monaco.editor.IContentWidget) => nodes.set(w.getId(), w.getDomNode()),
    removeContentWidget: (w: Monaco.editor.IContentWidget) => nodes.delete(w.getId()),
    layoutContentWidget: () => {},
    onDidChangeModelContent: (handler: () => void) => {
      contentListeners.add(handler);
      return { dispose: () => contentListeners.delete(handler) };
    },
  };
  const editor = new Proxy(known, {
    get: (target, prop: string) => (prop in target ? target[prop] : () => ({ dispose: () => {} })),
  }) as unknown as Monaco.editor.IStandaloneCodeEditor;
  const monaco = {
    Range: class {
      startLineNumber: number;
      startColumn: number;
      endLineNumber: number;
      endColumn: number;
      constructor(sl: number, sc: number, el: number, ec: number) {
        this.startLineNumber = sl;
        this.startColumn = sc;
        this.endLineNumber = el;
        this.endColumn = ec;
      }
    },
    editor: {
      TrackedRangeStickiness: { NeverGrowsWhenTypingAtEdges: 1 },
      ContentWidgetPositionPreference: { EXACT: 0, ABOVE: 1, BELOW: 2 },
    },
  } as unknown as typeof Monaco;
  const setState = (clientId: number, name: string, index: number) => {
    const pos = JSON.parse(
      JSON.stringify(Y.createRelativePositionFromTypeIndex(ytext, index)),
    ) as unknown;
    states.set(clientId, {
      name,
      color: presenceColor(name),
      selection: { anchor: pos, head: pos },
    });
    for (const handler of [...handlers]) handler();
  };
  const isIdle = () => {
    const node = [...nodes.values()][0];
    return node?.classList.contains("remote-cursor-label-idle") ?? null;
  };
  const cleanup = attachRemoteCursors(editor, monaco, awareness, ytext, doc);
  const emitContent = () => {
    for (const handler of [...contentListeners]) handler();
  };
  return { ytext, setState, isIdle, cleanup, emitContent };
}

describe("remote cursor label idle state and edits (AC-D2)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("stays hidden when an edit before the person's cursor shifts its index", () => {
    const { ytext, setState, isIdle, cleanup, emitContent } = setup();
    setState(7, "Alex", 5);
    expect(isIdle()).toBe(false);
    vi.advanceTimersByTime(LABEL_IDLE_MS);
    expect(isIdle()).toBe(true);

    ytext.insert(0, "zz");
    emitContent();
    expect(isIdle()).toBe(true);
    cleanup();
  });

  it("does not hide early when the person moves, then moves back", () => {
    const { setState, isIdle, cleanup } = setup();
    setState(7, "Alex", 5);
    vi.advanceTimersByTime(LABEL_IDLE_MS - 500);
    setState(7, "Alex", 6);
    vi.advanceTimersByTime(LABEL_IDLE_MS - 500);
    setState(7, "Alex", 5);
    vi.advanceTimersByTime(LABEL_IDLE_MS - 500);
    expect(isIdle()).toBe(false);
    vi.advanceTimersByTime(500);
    expect(isIdle()).toBe(true);
    cleanup();
  });
});
