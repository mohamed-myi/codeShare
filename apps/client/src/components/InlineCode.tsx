import type { ReactNode } from "react";

/** Classes for inline code in problem descriptions and hints (AC-F54). */
export const INLINE_CODE_CLASS =
  "border-b border-[var(--color-border-subtle)] px-0.5 font-[var(--font-family-mono)] text-xs text-[var(--color-text-primary)]";

interface InlineCodeOptions {
  /** The text is still arriving: hold back a trailing span whose closing run hasn't come yet. */
  isStreaming?: boolean;
}

interface Segment {
  isCode: boolean;
  text: string;
  offset: number;
}

/** The length of the backtick run that starts at `start`. */
function runLength(text: string, start: number): number {
  let end = start;
  while (text[end] === "`") end++;
  return end - start;
}

/** Where the closing run of exactly `length` backticks starts, or -1. */
function findClosingRun(text: string, from: number, length: number): number {
  let index = text.indexOf("`", from);
  while (index !== -1) {
    const found = runLength(text, index);
    if (found === length) return index;
    index = text.indexOf("`", index + found);
  }
  return -1;
}

/** Like Markdown: 1 space on each side is dropped when both are there and it isn't all spaces. */
function codeText(raw: string): string {
  const isPadded = raw.length > 2 && raw.startsWith(" ") && raw.endsWith(" ") && raw.trim() !== "";
  return isPadded ? raw.slice(1, -1) : raw;
}

function segmentsOf(text: string, isStreaming: boolean): Segment[] {
  const segments: Segment[] = [];
  let textStart = 0;
  let index = text.indexOf("`");
  const pushText = (end: number) => {
    if (end > textStart) {
      segments.push({ isCode: false, text: text.slice(textStart, end), offset: textStart });
    }
  };
  while (index !== -1) {
    const length = runLength(text, index);
    const contentStart = index + length;
    const close = findClosingRun(text, contentStart, length);
    if (close !== -1) {
      pushText(index);
      segments.push({
        isCode: true,
        text: codeText(text.slice(contentStart, close)),
        offset: index,
      });
      textStart = close + length;
      index = text.indexOf("`", textStart);
      continue;
    }
    if (isStreaming) {
      // The closing run may still be on its way, so show nothing of this span yet.
      pushText(index);
      return segments;
    }
    // No closing run: the backticks are plain text.
    index = text.indexOf("`", contentStart);
  }
  pushText(text.length);
  return segments;
}

/**
 * Renders spans between matching backtick runs, such as `x` or ``x``, as <code> and the
 * rest as text nodes. The input is never parsed as HTML.
 */
export function renderInlineCode(text: string, options: InlineCodeOptions = {}): ReactNode {
  return segmentsOf(text, options.isStreaming === true).map((segment) => {
    const key = `${segment.isCode ? "code" : "text"}-${segment.offset}`;
    if (segment.isCode) {
      return (
        <code key={key} className={INLINE_CODE_CLASS}>
          {segment.text}
        </code>
      );
    }
    return <span key={key}>{segment.text}</span>;
  });
}
