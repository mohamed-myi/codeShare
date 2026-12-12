/**
 * A polite live region that stays mounted, so screen readers hear "Copied" when it appears.
 */
export function CopiedAnnouncement({ isCopied }: { isCopied: boolean }) {
  return (
    <span role="status" aria-live="polite" className="sr-only">
      {isCopied ? "Copied" : ""}
    </span>
  );
}
