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

/** Reads the remote states, dropping any that fail validation (R-11). */
export function readRemoteCursors(
  awareness: PresenceAwareness,
  ytext: Y.Text,
  doc: Y.Doc,
): RemoteCursor[] {
  const cursors: RemoteCursor[] = [];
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
    cursors.push({ clientId, name, colorClass: presenceClass(color), anchor, head });
  }
  return cursors;
}

interface LabelWidget extends Monaco.editor.IContentWidget {
  node: HTMLDivElement;
  position: Monaco.IPosition;
}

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
    const cursors = readRemoteCursors(awareness, ytext, doc);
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
      label.node.className = `remote-cursor-label ${cursor.colorClass}`;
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
      editor.removeContentWidget(label);
      labels.delete(clientId);
    }
    decorations.set(next);
  };

  function createLabel(clientId: number, position: Monaco.IPosition): LabelWidget {
    const node = document.createElement("div");
    const widget: LabelWidget = {
      node,
      position,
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
    for (const label of labels.values()) editor.removeContentWidget(label);
    labels.clear();
    decorations.clear();
  };
}
