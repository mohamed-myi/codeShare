import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { CONTACT_EMAIL, LEGAL_LAST_UPDATED } from "../../lib/siteConfig.ts";
import { Footer } from "../Footer.tsx";

// Underlined so links in running text don't rely on color alone. The vertical
// padding grows the tap area to at least 24px without moving the lines (AC-L20).
const INLINE_LINK_CLASS =
  "py-1.5 underline underline-offset-2 transition-colors hover:text-[var(--color-text-primary)]";

export function LegalPage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <main className="min-h-screen bg-[var(--color-bg-primary)] px-4 py-8">
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
          <header className="flex flex-col gap-1">
            <Link
              to="/"
              className="flex w-fit items-center gap-1 text-xs text-[var(--color-text-tertiary)] hover:text-[var(--color-text-secondary)]"
            >
              <ArrowLeft size={12} aria-hidden="true" />
              CodeShare
            </Link>
            <h1 className="text-xl text-[var(--color-text-primary)]">{title}</h1>
          </header>

          <p className="max-w-[70ch] rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-warning-subtle)] p-4 text-sm text-[var(--color-warning-text)]">
            {`Draft. Not legal advice. Last updated: ${LEGAL_LAST_UPDATED}`}
          </p>

          {children}

          <LegalSection title="Contact">
            <p className="break-words">
              Questions about this page:{" "}
              <a href={`mailto:${CONTACT_EMAIL}`} className={INLINE_LINK_CLASS}>
                {CONTACT_EMAIL}
              </a>
            </p>
          </LegalSection>
        </div>
      </main>
      <Footer />
    </>
  );
}

export function LegalSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex max-w-[70ch] flex-col gap-2 text-sm leading-relaxed text-[var(--color-text-secondary)]">
      <h2 className="text-base font-medium text-[var(--color-text-primary)]">{title}</h2>
      {children}
    </section>
  );
}

export function LegalList({ children }: { children: ReactNode }) {
  return <ul className="flex list-disc flex-col gap-1 pl-5">{children}</ul>;
}

export function InlineLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className={INLINE_LINK_CLASS}>
      {children}
    </Link>
  );
}
