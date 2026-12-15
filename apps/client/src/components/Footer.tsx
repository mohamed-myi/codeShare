import { Link } from "react-router-dom";

const FOOTER_LINKS = [
  { to: "/", label: "Home" },
  { to: "/privacy", label: "Privacy" },
  { to: "/terms", label: "Terms" },
  { to: "/status", label: "Status" },
] as const;

export function Footer() {
  return (
    <footer className="bg-[var(--color-bg-primary)] px-4 pb-8">
      <nav aria-label="Footer" className="mx-auto w-full max-w-4xl">
        <ul className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-[var(--color-border-section)] pt-4 text-xs text-[var(--color-text-tertiary)]">
          {FOOTER_LINKS.map((link) => (
            <li key={link.to}>
              <Link
                to={link.to}
                className="inline-flex min-h-6 items-center transition-colors hover:text-[var(--color-text-secondary)]"
              >
                {link.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    </footer>
  );
}
