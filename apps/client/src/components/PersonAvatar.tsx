import { presenceClass, presenceColor } from "../lib/presenceColor.ts";

/** The first code point of the trimmed name, in upper case. */
export function avatarInitial(name: string): string {
  const [first = ""] = name.trim();
  return first.toUpperCase();
}

/**
 * A person in the menu header (AC-H3c): a 24 px circle with the name's initial in the person's
 * presence color, filled while online and hollow while offline. The name reaches the page only as
 * text and attribute values, never as CSS (R-11).
 */
export function PersonAvatar({
  name,
  label,
  isConnected,
}: {
  name: string;
  /** "<name>, <role>, <state>", the accessible name and the tooltip. */
  label: string;
  isConnected: boolean;
}) {
  const shape = isConnected
    ? "bg-[var(--presence-color)] text-[var(--color-bg-primary)]"
    : "border border-[var(--presence-color)] bg-transparent text-[var(--presence-color)]";
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={`${presenceClass(presenceColor(name))} inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-medium leading-none ${shape}`}
    >
      <span aria-hidden="true">{avatarInitial(name)}</span>
    </span>
  );
}
