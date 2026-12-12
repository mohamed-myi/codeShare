import { Link } from "react-router-dom";
import { usePageTitle } from "../hooks/usePageTitle.ts";

export function NotFoundPage() {
  usePageTitle("Page not found");
  return (
    <main className="app-screen flex min-h-screen items-center justify-center px-6">
      <div className="flex flex-col items-center gap-3 text-center">
        <h1 className="text-xl text-[var(--color-text-primary)]">Page not found</h1>
        <p className="text-sm text-[var(--color-text-secondary)]">
          This page doesn't exist or the link is wrong.
        </p>
        <Link
          to="/"
          className="text-sm text-[var(--color-text-primary)] underline underline-offset-2"
        >
          Go to Home
        </Link>
      </div>
    </main>
  );
}
