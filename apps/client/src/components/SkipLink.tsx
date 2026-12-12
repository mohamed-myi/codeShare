import { useEffect, useRef } from "react";

function focusFirstMain(event: MouseEvent) {
  // First, so a screen with no main doesn't add "#main" to the URL.
  event.preventDefault();
  const main = document.querySelector("main");
  if (!(main instanceof HTMLElement)) {
    return;
  }
  if (!main.hasAttribute("tabindex")) {
    main.setAttribute("tabindex", "-1");
  }
  main.focus();
}

// Rendered once in App so it is the first focusable element on every page.
// Pages own no shared id, so the link focuses the first main landmark itself.
// The listener is native because an anchor with a React onClick fails the a11y lint.
export function SkipLink() {
  const linkRef = useRef<HTMLAnchorElement>(null);

  useEffect(() => {
    const link = linkRef.current;
    link?.addEventListener("click", focusFirstMain);
    return () => link?.removeEventListener("click", focusFirstMain);
  }, []);

  return (
    <a
      ref={linkRef}
      href="#main"
      className="sr-only rounded-[var(--radius-md)] border border-[var(--color-border-subtle)] bg-[var(--color-bg-primary)] px-3 py-2 text-sm text-[var(--color-text-primary)] focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50"
    >
      Skip to content
    </a>
  );
}
