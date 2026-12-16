import { Loader2, LockKeyhole } from "lucide-react";
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { focusPageStart } from "../hooks/useFocusReset.ts";
import { usePageTitle } from "../hooks/usePageTitle.ts";
import { ACCESS_REQUIRED_EVENT } from "../lib/accessEvents.ts";
import { fetchAccessSession, loginWithInviteCode } from "../lib/api.js";
import { FIELD_LABEL_CLASS } from "../lib/formStyles.ts";

type AccessState = "checking" | "authorized" | "locked" | "unavailable";

export function AccessGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AccessState>("checking");
  const errorId = useId();
  const [attempt, setAttempt] = useState(0);
  const retryButton = useRef<HTMLButtonElement>(null);
  const recoverFocus = useRef(false);
  useLayoutEffect(() => {
    if (state === "checking" || !recoverFocus.current) return;
    recoverFocus.current = false;
    if (state === "unavailable") retryButton.current?.focus();
    else focusPageStart();
  }, [state]);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const refreshSession = useCallback(async (isActive: () => boolean = () => true) => {
    setState("checking");
    setError(null);
    try {
      const session = await fetchAccessSession();
      if (!isActive()) return;
      setState(session.authenticated ? "authorized" : "locked");
    } catch {
      if (!isActive()) return;
      setState("unavailable");
    }
  }, []);

  useEffect(() => {
    let active = true;
    void refreshSession(() => active);

    const handleAccessRequired = () => {
      if (!active) return;
      setCode("");
      setError("Access expired. Enter your invite code again.");
      setState("locked");
    };
    window.addEventListener(ACCESS_REQUIRED_EVENT, handleAccessRequired);

    return () => {
      active = false;
      window.removeEventListener(ACCESS_REQUIRED_EVENT, handleAccessRequired);
    };
  }, [refreshSession]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = code.trim();
    if (!trimmed) return;

    setAttempt((count) => count + 1);
    recoverFocus.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const session = await loginWithInviteCode(trimmed);
      setState(session.authenticated ? "authorized" : "locked");
      if (!session.authenticated) {
        recoverFocus.current = false;
        setError("Invalid invite code.");
      }
    } catch (loginError) {
      recoverFocus.current = false;
      setError(loginError instanceof Error ? loginError.message : "Invalid invite code.");
    } finally {
      setSubmitting(false);
    }
  }

  if (state === "checking") {
    return <AccessChecking />;
  }

  if (state === "authorized") {
    return <>{children}</>;
  }

  if (state === "unavailable") {
    return (
      <AccessShell>
        <div className="fade-up-in mt-2 space-y-6">
          <p role="alert" className="text-sm text-[var(--color-error-text)]">
            We couldn't check your access. Check your connection and press Retry.
          </p>
          <button
            type="button"
            className="ui-flat-button w-full justify-center"
            ref={retryButton}
            onClick={() => {
              recoverFocus.current = true;
              void refreshSession();
            }}
          >
            Retry
          </button>
        </div>
      </AccessShell>
    );
  }

  return (
    <AccessShell>
      <form className="fade-up-in mt-2 space-y-6" onSubmit={handleSubmit}>
        <label className="block">
          <span className={FIELD_LABEL_CLASS}>Invite code</span>
          <input
            type="password"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            placeholder="Invite code"
            value={code}
            onChange={(event) => {
              setCode(event.target.value);
              if (error) setError(null);
            }}
            className="ui-line-control text-base"
            autoComplete="one-time-code"
          />
        </label>
        <button
          type="submit"
          className="ui-flat-button w-full justify-center"
          disabled={!code.trim() || submitting}
        >
          {submitting && <Loader2 size={16} className="animate-spin" />}
          {submitting ? "Entering..." : "Enter"}
        </button>
        {error && (
          <p
            id={errorId}
            key={attempt}
            role="alert"
            className="text-sm text-[var(--color-error-text)]"
          >
            {error}
          </p>
        )}
      </form>
    </AccessShell>
  );
}

// The gate's screens set the site title themselves. The gate's own body doesn't: its effect
// would run after an authorized page's and overwrite that page's title.
function AccessChecking() {
  usePageTitle();
  return (
    <div className="flex min-h-screen items-center justify-center bg-[var(--color-bg-primary)]">
      <div className="flex items-center gap-2 text-sm text-[var(--color-text-tertiary)]">
        <Loader2 size={16} className="animate-spin" />
        Loading...
      </div>
    </div>
  );
}

function AccessShell({ children }: { children: ReactNode }) {
  usePageTitle();
  return (
    <main className="app-screen flex min-h-screen flex-col px-6 py-8 md:px-10 md:py-10">
      <div className="mx-auto flex min-h-[calc(100dvh-4rem)] w-full max-w-7xl flex-1 flex-col">
        <div className="flex h-14 shrink-0 items-center border-b border-[var(--color-border-section)] text-sm text-[var(--color-text-secondary)]">
          <span className="font-medium tracking-[-0.02em] text-[var(--color-text-primary)]">
            CodeShare
          </span>
        </div>
        <section className="grid flex-1 items-start gap-16 pt-24 lg:grid-cols-[minmax(0,1fr)_400px] lg:pt-20">
          <div className="max-w-3xl">
            <div className="mb-6 flex size-10 items-center justify-center rounded-[var(--radius-md)] border border-[var(--color-border-subtle)] text-[var(--color-text-secondary)]">
              <LockKeyhole size={18} />
            </div>
            <h1 className="text-5xl leading-[0.96] font-medium tracking-[0] text-[var(--color-text-primary)] sm:text-6xl">
              CodeShare
            </h1>
            <p className="mt-5 text-sm text-[var(--color-text-tertiary)]">Private demo access.</p>
          </div>
          {children}
        </section>
        <footer className="mt-8 flex flex-wrap justify-center gap-x-6 gap-y-2">
          {["Privacy", "Terms", "Status"].map((label) => (
            <a
              key={label}
              href={`/${label.toLowerCase()}`}
              className="text-xs text-[var(--color-text-tertiary)] transition-colors hover:text-[var(--color-text-secondary)]"
            >
              {label}
            </a>
          ))}
        </footer>
      </div>
    </main>
  );
}
