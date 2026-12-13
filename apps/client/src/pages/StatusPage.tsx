import type { StatusResponse } from "@codeshare/shared";
import { Activity, ArrowLeft, CheckCircle2, Loader2 } from "lucide-react";
import { Fragment, useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Footer } from "../components/Footer.tsx";
import {
  badgeStateFor,
  DependencyBadge,
  withKnownServices,
} from "../components/status/DependencyBadge.tsx";
import { StatTile } from "../components/status/StatTile.tsx";
import { TimeSeriesChart } from "../components/status/TimeSeriesChart.tsx";
import { usePageTitle } from "../hooks/usePageTitle.ts";
import { fetchStatus } from "../lib/api.ts";

const REFRESH_INTERVAL_MS = 15_000;

// Series colors come from the app's color tokens (R-9). Blue and amber stay
// distinct for the common color vision deficiencies.
const SERIES_PRIMARY = "var(--color-info)";
const SERIES_SECONDARY = "var(--color-warning)";

function formatUptime(totalSeconds: number): string {
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  if (days > 0) {
    return `${days}d ${hours}h`;
  }
  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  return `${minutes}m`;
}

type LoadState = { kind: "loading" } | { kind: "error" } | { kind: "ready"; data: StatusResponse };

export function StatusPage() {
  usePageTitle("Status");
  const [state, setState] = useState<LoadState>({ kind: "loading" });

  const refresh = useCallback(async () => {
    try {
      const data = await fetchStatus();
      setState({ kind: "ready", data });
    } catch {
      setState((previous) => (previous.kind === "ready" ? previous : { kind: "error" }));
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  return (
    <>
      <main className="min-h-screen bg-[var(--color-bg-primary)] px-4 py-8">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
          <header className="flex flex-col gap-1">
            <Link
              to="/"
              className="flex w-fit items-center gap-1 text-xs text-[var(--color-text-tertiary)] hover:text-[var(--color-text-secondary)]"
            >
              <ArrowLeft size={12} aria-hidden="true" />
              CodeShare
            </Link>
            <h1 className="text-xl text-[var(--color-text-primary)]">System Status</h1>
            <p className="text-xs text-[var(--color-text-tertiary)]">
              Live metrics from the production server. Auto-refreshes every 15 seconds.
            </p>
          </header>

          {state.kind === "loading" ? (
            <div className="flex items-center gap-2 text-sm text-[var(--color-text-tertiary)]">
              <Loader2 size={16} className="animate-spin" aria-hidden="true" />
              Loading status...
            </div>
          ) : null}

          {state.kind === "error" ? (
            <div className="rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-error-subtle)] p-4 text-sm text-[var(--color-error-text)]">
              Unable to load status right now. Please try again shortly.
            </div>
          ) : null}

          {state.kind === "ready" ? <StatusContent data={state.data} /> : null}
        </div>
      </main>
      <Footer />
    </>
  );
}

const COMMIT_HASH = /^[0-9a-f]{40}$/;

/** A full commit hash shows as its first 7 characters, with the full hash in a tooltip (AC-L16a). */
function VersionLabel({ version }: { version: string }) {
  if (!COMMIT_HASH.test(version)) {
    return <>{version}</>;
  }
  return <span title={version}>{version.slice(0, 7)}</span>;
}

function StatusContent({ data }: { data: StatusResponse }) {
  const timestamps = data.history.map((bucket) => bucket.bucketTs);
  const latency = data.current.executionLatency;
  const services = withKnownServices(data.dependencies);
  // The headline follows the badges, not data.status alone: a service that
  // isn't configured here doesn't count against it.
  const allOperational = services.every((dependency) => {
    const state = badgeStateFor(dependency);
    return state === "operational" || state === "not_configured";
  });

  return (
    <>
      <div
        className={`flex flex-wrap items-center gap-2 rounded-lg border border-[var(--color-border-subtle)] p-4 text-sm ${
          allOperational
            ? "bg-[var(--color-success-subtle)] text-[var(--color-success-text)]"
            : "bg-[var(--color-warning-subtle)] text-[var(--color-warning-text)]"
        }`}
      >
        {allOperational ? (
          <CheckCircle2 size={16} aria-hidden="true" />
        ) : (
          <Activity size={16} aria-hidden="true" />
        )}
        {allOperational ? "All systems operational" : "Partial degradation"}
        <span className="ml-auto min-w-0 break-all text-xs text-[var(--color-text-tertiary)]">
          up {formatUptime(data.uptimeSeconds)} · <VersionLabel version={data.version} />
        </span>
      </div>

      <section aria-label="Live counters" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatTile label="Active rooms" value={String(data.current.activeRooms)} />
        <StatTile
          label="Live connections"
          value={String(data.current.socketConnections)}
          hint={`${data.current.yjsConnections} editor syncs`}
        />
        <StatTile label="Runs today" value={String(data.current.executionsToday)} />
        <StatTile label="Rooms created today" value={String(data.counters.roomsCreatedToday)} />
      </section>

      <TimeSeriesChart
        title="Run latency (24h)"
        unit="ms"
        timestamps={timestamps}
        series={[
          {
            name: "p50",
            color: SERIES_PRIMARY,
            points: data.history.map((bucket) => bucket.executionLatencyP50),
          },
          {
            name: "p95",
            color: SERIES_SECONDARY,
            points: data.history.map((bucket) => bucket.executionLatencyP95),
          },
        ]}
        emptyMessage="No runs recorded yet. Run some code to see latency here."
      />

      {latency ? (
        <p className="-mt-3 text-xs text-[var(--color-text-secondary)]">
          Since boot: p50 {latency.p50}ms · p95 {latency.p95}ms · p99 {latency.p99}ms across{" "}
          {latency.count} completed runs
        </p>
      ) : null}

      <TimeSeriesChart
        title="Completed runs per minute (24h)"
        unit=""
        timestamps={timestamps}
        series={[
          {
            name: "completed runs",
            color: SERIES_PRIMARY,
            points: data.history.map((bucket) => bucket.executionsCompleted),
          },
        ]}
        area
      />

      <section aria-label="Services" className="flex flex-col gap-2">
        <h2 className="text-sm text-[var(--color-text-primary)]">Services</h2>
        <div className="grid gap-2 sm:grid-cols-2">
          {services.map((dependency) => (
            <DependencyBadge key={dependency.name} dependency={dependency} />
          ))}
        </div>
      </section>

      <details className="rounded-lg border border-[var(--color-border-subtle)] p-4 text-sm text-[var(--color-text-secondary)]">
        <summary className="cursor-pointer select-none text-[var(--color-text-primary)]">
          Server details
        </summary>
        <div className="mt-3 flex flex-col gap-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <TimeSeriesChart
              title="Heap used (MB)"
              unit="MB"
              timestamps={timestamps}
              series={[
                {
                  name: "heap",
                  color: SERIES_PRIMARY,
                  points: data.history.map((bucket) => bucket.heapUsedMB),
                },
              ]}
              area
            />
            <TimeSeriesChart
              title="Event loop lag (ms)"
              unit="ms"
              timestamps={timestamps}
              series={[
                {
                  name: "lag",
                  color: SERIES_PRIMARY,
                  points: data.history.map((bucket) => bucket.eventLoopLagMs),
                },
              ]}
              area
            />
          </div>
          <dl
            aria-label="Dependency circuits"
            className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs"
          >
            {data.dependencies.map((dependency) => (
              <Fragment key={dependency.name}>
                <dt className="font-mono text-[var(--color-text-primary)]">{dependency.name}</dt>
                <dd className="text-[var(--color-text-tertiary)]">
                  circuit {dependency.circuitState.replace("_", " ")}
                </dd>
              </Fragment>
            ))}
          </dl>
        </div>
      </details>

      <section aria-label="Feature activity" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatTile
          label="Hints delivered"
          value={String(data.counters.hintsDeliveredToday)}
          hint="today"
        />
        <StatTile
          label="AI interviewer messages"
          value={String(data.counters.interviewerInterventionsToday)}
          hint="today"
        />
        <StatTile
          label="Scorecards generated"
          value={String(data.counters.scorecardsGeneratedToday)}
          hint="today"
        />
        <StatTile
          label="Rate-limit rejections"
          value={String(data.counters.rateLimitRejectionsToday)}
          hint="today"
        />
      </section>
    </>
  );
}
