/**
 * A polite live region that stays mounted, so screen readers hear "Copied" when it appears.
 * The text is keyed by the copy count, so a repeat copy replaces the text node and is
 * announced again.
 */
export function CopiedAnnouncement({
  isCopied,
  copyCount = 0,
}: {
  isCopied: boolean;
  copyCount?: number;
}) {
  return (
    <span role="status" aria-live="polite" className="sr-only">
      {isCopied ? <span key={copyCount}>Copied</span> : null}
    </span>
  );
}
