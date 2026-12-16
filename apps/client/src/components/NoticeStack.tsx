import { X } from "lucide-react";
import { type ReactNode, type Ref, useRef } from "react";
import { ICON_BUTTON_CLASS } from "../lib/iconButton.ts";

export type NoticeKind = "error" | "info";

export interface NoticeAction {
  label: string;
  onClick: () => void;
  isDisabled?: boolean;
  icon?: ReactNode;
}

interface NoticeCardProps {
  kind: NoticeKind;
  text: string;
  action?: NoticeAction;
  onDismiss?: () => void;
  testId?: string;
}

/** 1 notice. The text is rendered as a text node, never as HTML. */
export function NoticeCard({ kind, text, action, onDismiss, testId }: NoticeCardProps) {
  const previousFocus = useRef<HTMLElement | null>(null);
  const textColor =
    kind === "error" ? "text-[var(--color-error-text)]" : "text-[var(--color-text-primary)]";
  // The card lets clicks through and only its buttons catch them, so a notice never blocks
  // what is under it while it shows.
  return (
    <div
      data-testid={testId}
      className={`pointer-events-none flex w-full max-w-xl items-center gap-3 rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-bg-secondary)] px-4 py-2 text-xs ${textColor}`}
    >
      <span className="flex-1">{text}</span>
      {action && (
        <button
          type="button"
          className="ui-flat-button pointer-events-auto px-3 py-1 text-xs"
          onClick={action.onClick}
          disabled={action.isDisabled}
        >
          {action.icon}
          {action.label}
        </button>
      )}
      {onDismiss && (
        <button
          type="button"
          className={`ui-ghost-button ${ICON_BUTTON_CLASS} pointer-events-auto p-1`}
          aria-label="Dismiss notice"
          onFocus={({ relatedTarget }) => {
            previousFocus.current = relatedTarget instanceof HTMLElement ? relatedTarget : null;
          }}
          onClick={({ currentTarget }) => {
            const previous = previousFocus.current;
            onDismiss();
            if (previous?.isConnected && !currentTarget.parentElement?.contains(previous)) {
              previous.focus();
              if (document.activeElement === previous) return;
            }
            const main = document.querySelector("main");
            if (main && !main.hasAttribute("tabindex")) main.tabIndex = -1;
            main?.focus();
          }}
        >
          <X size={12} />
        </button>
      )}
    </div>
  );
}

const REGION_CLASS = "flex w-full flex-col items-center gap-2";

interface NoticeStackProps {
  alertRef: Ref<HTMLDivElement>;
  politeRef: Ref<HTMLDivElement>;
  alerts: ReactNode;
  polite: ReactNode;
  /** False while no error shows, which keeps the empty alert region out of the accessibility tree. */
  hasAlerts: boolean;
}

/**
 * The overlay that holds every notice. It floats over the page so notices never move the layout.
 * Errors go in the alert region; every other notice goes in the polite live region.
 * The ref'd slot in each region holds the notices that follow room state.
 * It sits at the bottom of the viewport, clear of the header and the Solver toolbar row (AC-D1).
 * A page raises it with the `--notice-bottom-offset` custom property, as the phone Solver does
 * while its bottom action bar shows.
 */
export function NoticeStack({ alertRef, politeRef, alerts, polite, hasAlerts }: NoticeStackProps) {
  return (
    <div
      data-testid="notice-stack"
      className="pointer-events-none fixed inset-x-0 bottom-[calc(var(--notice-bottom-offset,0px)+1rem)] z-[15] flex flex-col items-center gap-2 px-4"
    >
      {/* The region stays in the DOM; a role="alert" region is announced when it is shown. */}
      <div role="alert" aria-atomic="false" className={REGION_CLASS} hidden={!hasAlerts}>
        <div ref={alertRef} className={REGION_CLASS} />
        {alerts}
      </div>
      <div role="status" aria-live="polite" aria-atomic="false" className={REGION_CLASS}>
        <div ref={politeRef} className={REGION_CLASS} />
        {polite}
      </div>
    </div>
  );
}
