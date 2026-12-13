import type { StatusDependency } from "@codeshare/shared";
import { AlertTriangle, CheckCircle2, MinusCircle, XCircle } from "lucide-react";
import { Fragment } from "react";

const STATE_PRESENTATION = {
  operational: {
    label: "Operational",
    Icon: CheckCircle2,
    className: "text-[var(--color-success-text)] bg-[var(--color-success-subtle)]",
  },
  recovering: {
    label: "Recovering",
    Icon: AlertTriangle,
    className: "text-[var(--color-warning-text)] bg-[var(--color-warning-subtle)]",
  },
  outage: {
    label: "Outage",
    Icon: XCircle,
    className: "text-[var(--color-error-text)] bg-[var(--color-error-subtle)]",
  },
  not_configured: {
    label: "Not configured",
    Icon: MinusCircle,
    className: "text-[var(--color-text-secondary)] bg-[var(--color-bg-secondary)]",
  },
} as const;

/** A known service the server didn't report: its provider isn't set up here. */
export type MissingDependency = { name: string; circuitState: "not_configured" };
export type ServiceDependency = StatusDependency | MissingDependency;

/**
 * Friendly names for the server's dependency ids (see collectDependencyStates
 * in apps/server/src/index.ts): Groq serves hints and OpenAI serves the
 * interviewer. A list leaves room for a dependency that backs more than one
 * feature. Unknown ids fall back to the raw id.
 */
const SERVICE_NAMES: Record<string, readonly string[]> = {
  judge0: ["Code runner"],
  groq: ["AI hints"],
  openai: ["AI interviewer"],
};

export function serviceNamesFor(dependencyName: string): readonly string[] {
  return Object.hasOwn(SERVICE_NAMES, dependencyName)
    ? (SERVICE_NAMES[dependencyName] ?? [dependencyName])
    : [dependencyName];
}

/**
 * Every known service in a fixed order, plus any unknown ones the server
 * reported. The server leaves out a provider without an API key, so a known
 * service it didn't report is shown as not configured instead of disappearing.
 */
export function withKnownServices(dependencies: StatusDependency[]): ServiceDependency[] {
  const known: ServiceDependency[] = Object.keys(SERVICE_NAMES).map(
    (name) =>
      dependencies.find((dependency) => dependency.name === name) ?? {
        name,
        circuitState: "not_configured",
      },
  );
  const unknown = dependencies.filter(
    (dependency) => !Object.hasOwn(SERVICE_NAMES, dependency.name),
  );
  return [...known, ...unknown];
}

export type BadgeState = keyof typeof STATE_PRESENTATION;

/**
 * The badge state of a service. Availability wins over the circuit state: the
 * server can mark a dependency unavailable while its own breaker is closed or
 * half open (for example, when the runner rejected the API key).
 */
export function badgeStateFor(dependency: ServiceDependency): BadgeState {
  if (dependency.circuitState === "not_configured") {
    return "not_configured";
  }
  if (!dependency.available || dependency.circuitState === "open") {
    return "outage";
  }
  return dependency.circuitState === "half_open" ? "recovering" : "operational";
}

/** Status is never color alone: every badge carries an icon and a label. */
export function DependencyBadge({ dependency }: { dependency: ServiceDependency }) {
  const presentation = STATE_PRESENTATION[badgeStateFor(dependency)];
  const { Icon } = presentation;

  return (
    <div className="flex items-center justify-between rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-bg-tertiary)] px-4 py-3">
      <span className="flex flex-wrap items-center gap-x-2 text-sm text-[var(--color-text-primary)]">
        {serviceNamesFor(dependency.name).map((name, index) => (
          <Fragment key={name}>
            {index > 0 ? (
              <span aria-hidden="true" className="text-[var(--color-text-tertiary)]">
                ·
              </span>
            ) : null}
            <span>{name}</span>
          </Fragment>
        ))}
      </span>
      <span
        className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs ${presentation.className}`}
      >
        <Icon size={13} aria-hidden="true" />
        {presentation.label}
      </span>
    </div>
  );
}
