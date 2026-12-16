import { formatRetryAfter } from "@codeshare/shared";
import { useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import { usePageTitle } from "../hooks/usePageTitle.ts";
import type { JoinFailure } from "../reducers/roomReducer.ts";

function copy(failure: JoinFailure) {
  switch (failure.kind) {
    case "not_found":
      return { title: "Room not found", text: "This room doesn't exist or has closed." };
    case "rate_limited":
      return { title: "Too many join attempts", text: formatRetryAfter(failure.retryAfterSeconds) };
    case "full":
      return {
        title: "This room is full",
        text: "Ask your partner for a new invite, or create a room.",
      };
    case "unavailable":
      return {
        title: "Couldn't join the room",
        text: "The room is unavailable right now. Try again shortly.",
      };
  }
}

export function JoinFailurePage({
  failure,
  afterRetry,
  retry,
}: {
  failure: JoinFailure;
  afterRetry: boolean;
  retry: () => void;
}) {
  const { title, text } = copy(failure);
  usePageTitle(title);
  const heading = useRef<HTMLHeadingElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const target = afterRetry ? (button.current ?? heading.current) : heading.current;
    if (
      afterRetry ||
      document.activeElement === document.body ||
      document.activeElement?.id === "page-start"
    )
      target?.focus();
  }, [afterRetry]);
  return (
    <main className="app-screen flex min-h-screen items-center px-6 py-8 md:px-10">
      <div
        role="alert"
        className="mx-auto w-full max-w-3xl border-t border-[var(--color-border-section)] pt-8"
      >
        <h1
          ref={heading}
          tabIndex={-1}
          className="text-4xl font-medium tracking-[-0.04em] text-[var(--color-text-primary)]"
        >
          {title}
        </h1>
        <p className="mt-4 max-w-xl text-base leading-7 text-[var(--color-text-secondary)]">
          {text}
        </p>
        <div className="mt-6 flex flex-wrap items-center gap-3">
          {failure.kind === "unavailable" && (
            <button type="button" ref={button} className="ui-flat-button text-sm" onClick={retry}>
              Retry
            </button>
          )}
          <Link to="/" className="ui-ghost-button text-sm">
            Go to Home
          </Link>
        </div>
      </div>
    </main>
  );
}
