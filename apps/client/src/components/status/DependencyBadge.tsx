import type { StatusDependency } from "@codeshare/shared";
import { AlertTriangle, CheckCircle2, XCircle } from "lucide-react";

const STATE_PRESENTATION = {
  closed: {
    label: "Operational",
    Icon: CheckCircle2,
    className: "text-[var(--color-success-text)] bg-[var(--color-success-subtle)]",
  },
  half_open: {
    label: "Recovering",
    Icon: AlertTriangle,
    className: "text-[var(--color-warning-text)] bg-[var(--color-warning-subtle)]",
  },
  open: {
    label: "Outage",
    Icon: XCircle,
    className: "text-[var(--color-error-text)] bg-[var(--color-error-subtle)]",
  },
} as const;

/** Status is never color alone: every badge carries an icon and a label. */
export function DependencyBadge({ dependency }: { dependency: StatusDependency }) {
  const presentation = STATE_PRESENTATION[dependency.circuitState];
  const { Icon } = presentation;

  return (
    <div className="flex items-center justify-between rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-bg-tertiary)] px-4 py-3">
      <span className="font-mono text-sm text-[var(--color-text-primary)]">{dependency.name}</span>
      <span
        className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs ${presentation.className}`}
      >
        <Icon size={13} aria-hidden="true" />
        {presentation.label}
      </span>
    </div>
  );
}
