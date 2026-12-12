import type { ReactNode } from "react";

/** Classes for inline code in problem descriptions and hints (AC-F54). */
export const INLINE_CODE_CLASS =
  "border-b border-[var(--color-border-subtle)] px-0.5 font-[var(--font-family-mono)] text-xs text-[var(--color-text-primary)]";

/**
 * Renders `backticked` spans as <code> and the rest as text nodes. The input is
 * never parsed as HTML.
 */
export function renderInlineCode(text: string): ReactNode {
  const parts = text.split(/(`[^`]+`)/g);
  let offset = 0;

  return parts.map((part) => {
    const isCode = part.length > 2 && part.startsWith("`") && part.endsWith("`");
    const key = `${isCode ? "code" : "text"}-${offset}`;
    offset += part.length;

    if (isCode) {
      return (
        <code key={key} className={INLINE_CODE_CLASS}>
          {part.slice(1, -1)}
        </code>
      );
    }
    return <span key={key}>{part}</span>;
  });
}
