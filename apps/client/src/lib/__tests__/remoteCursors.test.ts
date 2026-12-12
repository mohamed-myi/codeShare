import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { parseDisplayName, presenceClass, presenceColor } from "../presenceColor.ts";
import { isPresenceAwareness, readRemoteCursors } from "../remoteCursors.ts";

function setup() {
  const doc = new Y.Doc();
  const ytext = doc.getText("monaco");
  ytext.insert(0, "abcdef");
  const states = new Map<number, Record<string, unknown>>();
  const awareness = {
    clientID: doc.clientID,
    getStates: () => states,
    on: () => {},
    off: () => {},
  };
  const sel = (anchor: number, head: number, type: Y.Text = ytext) => ({
    anchor: Y.createRelativePositionFromTypeIndex(type, anchor),
    head: Y.createRelativePositionFromTypeIndex(type, head),
  });
  return { doc, ytext, states, awareness, sel };
}

describe("readRemoteCursors", () => {
  it("reads a JSON round-tripped selection, as the wire sends it", () => {
    const { doc, ytext, states, awareness, sel } = setup();
    const wire = JSON.parse(JSON.stringify(sel(1, 3)));
    states.set(7, { name: "  Alex  ", color: presenceColor("Alex"), selection: wire });
    expect(readRemoteCursors(awareness, ytext, doc)).toEqual([
      {
        clientId: 7,
        name: "Alex",
        colorClass: presenceClass(presenceColor("Alex")),
        anchor: 1,
        head: 3,
      },
    ]);
  });

  it("skips the local client, a selection in another text and a missing selection", () => {
    const { doc, ytext, states, awareness, sel } = setup();
    const other = doc.getText("other");
    other.insert(0, "xyz");
    states.set(awareness.clientID, {
      name: "Me",
      color: presenceColor("Me"),
      selection: sel(0, 1),
    });
    states.set(8, { name: "Blair", color: presenceColor("Blair"), selection: sel(0, 1, other) });
    states.set(9, { name: "Casey", color: presenceColor("Casey") });
    expect(readRemoteCursors(awareness, ytext, doc)).toEqual([]);
  });

  it("skips a color that is a palette token with extra text", () => {
    const { doc, ytext, states, awareness, sel } = setup();
    states.set(7, { name: "Alex", color: `${presenceColor("Alex")};x`, selection: sel(0, 0) });
    expect(readRemoteCursors(awareness, ytext, doc)).toEqual([]);
  });
});

describe("isPresenceAwareness", () => {
  it("rejects values that are not awareness objects", () => {
    expect(isPresenceAwareness("awareness-object")).toBe(false);
    expect(isPresenceAwareness(null)).toBe(false);
    expect(isPresenceAwareness({ clientID: 1 })).toBe(false);
  });
});

describe("parseDisplayName", () => {
  it("follows the display name rules", () => {
    expect(parseDisplayName(" Dana ")).toBe("Dana");
    expect(parseDisplayName("x".repeat(30))).toBe("x".repeat(30));
    expect(parseDisplayName("x".repeat(31))).toBeNull();
    expect(parseDisplayName("   ")).toBeNull();
    expect(parseDisplayName(undefined)).toBeNull();
  });
});
