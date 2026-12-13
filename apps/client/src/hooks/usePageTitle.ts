import { useEffect } from "react";

export const SITE_NAME = "CodeShare";

/**
 * Builds a page title from its parts, most specific first, and ends it with the site
 * name. Empty parts are dropped, so a missing room code never leaves a stray separator.
 */
export function formatPageTitle(...parts: Array<string | null | undefined>): string {
  return [...parts, SITE_NAME]
    .map((part) => part?.trim() ?? "")
    .filter((part) => part.length > 0)
    .join(" | ");
}

/**
 * Sets `document.title` to the given parts followed by the site name. The title is
 * assigned as text, so server text such as a problem title is never parsed as HTML.
 */
export function usePageTitle(...parts: Array<string | null | undefined>): void {
  const title = formatPageTitle(...parts);
  useEffect(() => {
    document.title = title;
  }, [title]);
}
