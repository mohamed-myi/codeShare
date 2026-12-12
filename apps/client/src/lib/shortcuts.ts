/**
 * Keyboard shortcut labels and matching for the Solver (AC-F38, AC-F4).
 * Run is Cmd/Ctrl+Enter and Submit is Cmd/Ctrl+Shift+Enter: Cmd on a Mac, Ctrl elsewhere.
 */

export type ShortcutAction = "run" | "submit";

/** True on macOS, iPadOS and iOS, where the primary modifier is Cmd. */
export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const source = `${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`;
  return /mac|iphone|ipad|ipod/i.test(source);
}

export interface ShortcutLabels {
  run: string;
  submit: string;
  /** Monaco's "Toggle Tab key moves focus" binding. */
  tabFocus: string;
}

export function getShortcutLabels(isMac = isMacPlatform()): ShortcutLabels {
  const mod = isMac ? "Cmd" : "Ctrl";
  return {
    run: `${mod}+Enter`,
    submit: `${mod}+Shift+Enter`,
    tabFocus: isMac ? "Ctrl+Shift+M" : "Ctrl+M",
  };
}

/** `aria-keyshortcuts` values, in the format that attribute expects. */
export function getAriaKeyShortcuts(isMac = isMacPlatform()): Record<ShortcutAction, string> {
  const mod = isMac ? "Meta" : "Control";
  return { run: `${mod}+Enter`, submit: `${mod}+Shift+Enter` };
}

interface KeyLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

/** The Solver action a key event asks for, or null when it is not a Solver shortcut. */
export function matchShortcut(event: KeyLike, isMac = isMacPlatform()): ShortcutAction | null {
  if (event.key !== "Enter" || event.altKey) return null;
  const primary = isMac ? event.metaKey : event.ctrlKey;
  const other = isMac ? event.ctrlKey : event.metaKey;
  if (!primary || other) return null;
  return event.shiftKey ? "submit" : "run";
}
