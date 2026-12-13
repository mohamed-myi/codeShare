import { describe, expect, it } from "vitest";
import { getAriaKeyShortcuts, getShortcutLabels, matchShortcut } from "../shortcuts.ts";

function key(overrides: Partial<Parameters<typeof matchShortcut>[0]> = {}) {
  return {
    key: "Enter",
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    ...overrides,
  };
}

describe("matchShortcut", () => {
  it("maps Ctrl+Enter and Ctrl+Shift+Enter outside a Mac", () => {
    expect(matchShortcut(key({ ctrlKey: true }), false)).toBe("run");
    expect(matchShortcut(key({ ctrlKey: true, shiftKey: true }), false)).toBe("submit");
  });

  it("maps Cmd+Enter and Cmd+Shift+Enter on a Mac", () => {
    expect(matchShortcut(key({ metaKey: true }), true)).toBe("run");
    expect(matchShortcut(key({ metaKey: true, shiftKey: true }), true)).toBe("submit");
  });

  it("ignores the other platform's modifier", () => {
    expect(matchShortcut(key({ ctrlKey: true }), true)).toBeNull();
    expect(matchShortcut(key({ metaKey: true }), false)).toBeNull();
  });

  it("ignores Enter without the modifier, with Alt, or with both modifiers", () => {
    expect(matchShortcut(key(), false)).toBeNull();
    expect(matchShortcut(key({ shiftKey: true }), false)).toBeNull();
    expect(matchShortcut(key({ ctrlKey: true, altKey: true }), false)).toBeNull();
    expect(matchShortcut(key({ ctrlKey: true, metaKey: true }), false)).toBeNull();
  });

  it("ignores other keys with the modifier", () => {
    expect(matchShortcut(key({ key: "s", ctrlKey: true }), false)).toBeNull();
  });
});

describe("shortcut labels", () => {
  it("uses Cmd and Monaco's Mac Tab key on a Mac", () => {
    expect(getShortcutLabels(true)).toEqual({
      run: "Cmd+Enter",
      submit: "Cmd+Shift+Enter",
      tabFocus: "Ctrl+Shift+M",
    });
    expect(getAriaKeyShortcuts(true)).toEqual({ run: "Meta+Enter", submit: "Meta+Shift+Enter" });
  });

  it("uses Ctrl elsewhere", () => {
    expect(getShortcutLabels(false)).toEqual({
      run: "Ctrl+Enter",
      submit: "Ctrl+Shift+Enter",
      tabFocus: "Ctrl+M",
    });
    expect(getAriaKeyShortcuts(false)).toEqual({
      run: "Control+Enter",
      submit: "Control+Shift+Enter",
    });
  });
});
