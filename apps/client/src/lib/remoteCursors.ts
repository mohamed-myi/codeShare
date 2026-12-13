import type * as Monaco from "monaco-editor";
import * as Y from "yjs";
import { z } from "zod";
import { isPresenceColor, parseDisplayName, presenceClass } from "./presenceColor.ts";

/** The part of a y-protocols Awareness this module reads. */
export interface PresenceAwareness {
  clientID: number;
  getStates(): Map<number, Record<string, unknown>>;
  on(event: "change", handler: () => void): void;
  off(event: "change", handler: () => void): void;
}

export function isPresenceAwareness(value: unknown): value is PresenceAwareness {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<Record<keyof PresenceAwareness, unknown>>;
  return (
    typeof candidate.clientID === "number" &&
    typeof candidate.getStates === "function" &&
    typeof candidate.on === "function" &&
    typeof candidate.off === "function"
  );
}

const idSchema = z.object({ client: z.number(), clock: z.number() });

const relativePositionSchema = z.object({
  type: idSchema.nullish(),
  tname: z.string().nullish(),
  item: idSchema.nullish(),
  assoc: z.number().optional(),
});

// y-monaco wire format for the selection, plus the fields YjsProvider sets.
const remoteStateSchema = z.object({
  name: z.unknown(),
  color: z.unknown(),
  selection: z.object({ anchor: relativePositionSchema, head: relativePositionSchema }),
});

interface RemoteCursor {
  clientId: number;
  name: string;
  colorClass: string;
  anchor: number;
  head: number;
}

function toIndex(
  json: z.infer<typeof relativePositionSchema>,
  ytext: Y.Text,
  doc: Y.Doc,
): number | null {
  try {
    const absolute = Y.createAbsolutePositionFromRelativePosition(
      Y.createRelativePositionFromJSON(json),
      doc,
    );
    return absolute && absolute.type === ytext ? absolute.index : null;
  } catch {
    return null;
  }
}

/** A remote cursor plus a key that changes only when the selection changes. */
interface TrackedCursor extends RemoteCursor {
  selectionKey: string;
}

/** Reads the remote states, dropping any that fail validation (R-11). */
export function readRemoteCursors(
  awareness: PresenceAwareness,
  ytext: Y.Text,
  doc: Y.Doc,
): RemoteCursor[] {
  return readTrackedCursors(awareness, ytext, doc).map(
    ({ selectionKey: _selectionKey, ...cursor }) => cursor,
  );
}

function readTrackedCursors(
  awareness: PresenceAwareness,
  ytext: Y.Text,
  doc: Y.Doc,
): TrackedCursor[] {
  const cursors: TrackedCursor[] = [];
  for (const [clientId, raw] of awareness.getStates()) {
    if (clientId === awareness.clientID) continue;
    const parsed = remoteStateSchema.safeParse(raw);
    if (!parsed.success) continue;
    const name = parseDisplayName(parsed.data.name);
    const { color } = parsed.data;
    if (name === null || !isPresenceColor(color)) continue;
    const anchor = toIndex(parsed.data.selection.anchor, ytext, doc);
    const head = toIndex(parsed.data.selection.head, ytext, doc);
    if (anchor === null || head === null) continue;
    // The relative positions survive edits elsewhere in the text, so the key
    // only changes when the person moves their cursor or selection.
    const selectionKey = JSON.stringify(parsed.data.selection);
    cursors.push({ clientId, name, colorClass: presenceClass(color), anchor, head, selectionKey });
  }
  return cursors;
}

interface LabelWidget extends Monaco.editor.IContentWidget {
  node: HTMLDivElement;
  position: Monaco.IPosition;
  selectionKey: string;
  idle: boolean;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

/** How long a name label stays after the person's last cursor or selection change (AC-D2). */
export const LABEL_IDLE_MS = 3000;

/**
 * Draws each remote person's selection and cursor as decorations and their
 * display name as a content widget. Returns a cleanup function.
 */
export function attachRemoteCursors(
  editor: Monaco.editor.IStandaloneCodeEditor,
  monaco: typeof Monaco,
  awareness: PresenceAwareness,
  ytext: Y.Text,
  doc: Y.Doc,
): () => void {
  const decorations = editor.createDecorationsCollection();
  const labels = new Map<number, LabelWidget>();
  const stickiness = monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges;
  const preference = monaco.editor.ContentWidgetPositionPreference;

  const render = () => {
    const model = editor.getModel();
    if (!model) return;
    const cursors = readTrackedCursors(awareness, ytext, doc);
    const next: Monaco.editor.IModelDeltaDecoration[] = [];
    const seen = new Set<number>();

    for (const cursor of cursors) {
      const anchor = model.getPositionAt(cursor.anchor);
      const head = model.getPositionAt(cursor.head);
      const [start, end] = cursor.anchor <= cursor.head ? [anchor, head] : [head, anchor];
      if (cursor.anchor !== cursor.head) {
        next.push({
          range: new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column),
          options: { className: `remote-selection ${cursor.colorClass}`, stickiness },
        });
      }
      next.push({
        range: new monaco.Range(head.lineNumber, head.column, head.lineNumber, head.column),
        options: { beforeContentClassName: `remote-cursor ${cursor.colorClass}`, stickiness },
      });

      seen.add(cursor.clientId);
      const existing = labels.get(cursor.clientId);
      const label = existing ?? createLabel(cursor.clientId, head);
      if (!existing || existing.selectionKey !== cursor.selectionKey) {
        label.selectionKey = cursor.selectionKey;
        markActive(label);
      }
      label.node.className = `remote-cursor-label ${cursor.colorClass}${
        label.idle ? " remote-cursor-label-idle" : ""
      }`;
      label.node.dataset.presence = cursor.colorClass;
      // Text node only, never HTML (R-11).
      label.node.textContent = cursor.name;
      label.position = { lineNumber: head.lineNumber, column: head.column };
      if (existing) {
        editor.layoutContentWidget(label);
      } else {
        labels.set(cursor.clientId, label);
        editor.addContentWidget(label);
      }
    }

    for (const [clientId, label] of labels) {
      if (seen.has(clientId)) continue;
      clearIdleTimer(label);
      editor.removeContentWidget(label);
      labels.delete(clientId);
    }
    decorations.set(next);
  };

  function clearIdleTimer(label: LabelWidget) {
    if (label.idleTimer !== null) clearTimeout(label.idleTimer);
    label.idleTimer = null;
  }

  // Shows the label and restarts that person's idle wait.
  function markActive(label: LabelWidget) {
    clearIdleTimer(label);
    label.idle = false;
    label.idleTimer = setTimeout(() => {
      label.idleTimer = null;
      label.idle = true;
      label.node.classList.add("remote-cursor-label-idle");
    }, LABEL_IDLE_MS);
  }

  function createLabel(clientId: number, position: Monaco.IPosition): LabelWidget {
    const node = document.createElement("div");
    const widget: LabelWidget = {
      node,
      position,
      selectionKey: "",
      idle: false,
      idleTimer: null,
      getId: () => `remote-cursor-label-${clientId}`,
      getDomNode: () => node,
      getPosition: () => ({
        position: widget.position,
        preference: [preference.ABOVE, preference.BELOW],
      }),
    };
    return widget;
  }

  render();
  awareness.on("change", render);
  const contentListener = editor.onDidChangeModelContent(render);

  return () => {
    awareness.off("change", render);
    contentListener.dispose();
    for (const label of labels.values()) {
      clearIdleTimer(label);
      editor.removeContentWidget(label);
    }
    labels.clear();
    decorations.clear();
  };
}
