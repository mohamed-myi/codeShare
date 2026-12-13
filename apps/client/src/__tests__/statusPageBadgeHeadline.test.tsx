import type { StatusDependency, StatusResponse } from "@codeshare/shared";
import { render, screen, waitFor, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { DependencyBadge } from "../components/status/DependencyBadge.tsx";
import { StatusPage } from "../pages/StatusPage.tsx";
import { server } from "./mocks/server.js";

// Acceptance tests for live-test-fixes c05-status-page (AC-M2a, AC-M2b, AC-M2f).

function buildStatus(overrides?: Partial<StatusResponse>): StatusResponse {
  return {
    status: "ok",
    uptimeSeconds: 3_600,
    version: "abc1234",
    startedAt: "2026-07-16T12:00:00.000Z",
    current: {
      timestamp: "2026-07-17T12:00:00.000Z",
      activeRooms: 4,
      socketConnections: 7,
      yjsConnections: 6,
      executionsToday: 17,
      executionLatency: { p50: 850, p95: 2100, p99: 4200, count: 31 },
      heapUsedMB: 61.2,
      rssMB: 130.4,
      eventLoopLagMs: 1.4,
    },
    dependencies: [
      { name: "judge0", circuitState: "closed", available: true },
      { name: "groq", circuitState: "closed", available: true },
      { name: "openai", circuitState: "closed", available: true },
    ],
    counters: {
      roomsCreatedToday: 12,
      hintsDeliveredToday: 4,
      interviewerInterventionsToday: 9,
      scorecardsGeneratedToday: 2,
      rateLimitRejectionsToday: 1,
    },
    history: [
      {
        bucketTs: "2026-07-17T11:58:00.000Z",
        activeRooms: 3,
        socketConnections: 5,
        executionsCompleted: 2,
        executionLatencyP50: 800,
        executionLatencyP95: 2000,
        heapUsedMB: 60.1,
        eventLoopLagMs: 1.2,
      },
      {
        bucketTs: "2026-07-17T11:59:00.000Z",
        activeRooms: 4,
        socketConnections: 7,
        executionsCompleted: 3,
        executionLatencyP50: 900,
        executionLatencyP95: 2200,
        heapUsedMB: 61.2,
        eventLoopLagMs: 1.4,
      },
    ],
    ...overrides,
  };
}

function withDependencies(dependencies: StatusDependency[]): StatusResponse {
  // The page is checked against what the server reports in the badges, so the
  // top-level status is "ok" on purpose: the headline must not read it alone.
  return buildStatus({ status: "ok", dependencies });
}

async function renderReadyStatusPage(response: StatusResponse) {
  server.use(http.get("/api/status", () => HttpResponse.json(response)));
  const view = render(
    <MemoryRouter>
      <StatusPage />
    </MemoryRouter>,
  );
  await waitFor(() => {
    expect(screen.getByRole("region", { name: "Services" })).toBeInTheDocument();
  });
  return view;
}

function servicesRegion() {
  return screen.getByRole("region", { name: "Services" });
}

function badgeRowFor(serviceName: string): HTMLElement {
  const label = within(servicesRegion()).getByText(serviceName);
  // The badge row is the element that holds both the service name and its state label.
  let row: HTMLElement | null = label;
  while (row && row.parentElement !== servicesRegion().lastElementChild) {
    row = row.parentElement;
  }
  if (!row) {
    throw new Error(`No badge row for ${serviceName}`);
  }
  return row;
}

describe("DependencyBadge state (AC-M2b)", () => {
  it.each([
    [{ name: "judge0", circuitState: "closed", available: false }, "Outage"],
    [{ name: "judge0", circuitState: "half_open", available: false }, "Outage"],
    [{ name: "judge0", circuitState: "open", available: false }, "Outage"],
    [{ name: "groq", circuitState: "half_open", available: true }, "Recovering"],
    [{ name: "openai", circuitState: "closed", available: true }, "Operational"],
  ] satisfies Array<[StatusDependency, string]>)("shows %o as %s", (dependency, expected) => {
    const { container } = render(<DependencyBadge dependency={dependency} />);
    const badge = within(container);

    expect(badge.getByText(expected)).toBeInTheDocument();
    for (const other of ["Outage", "Recovering", "Operational", "Not configured"]) {
      if (other !== expected) {
        expect(badge.queryByText(other)).toBeNull();
      }
    }
  });

  it("labels an unavailable closed-circuit badge with text, not an icon alone (R-8)", () => {
    const { container } = render(
      <DependencyBadge dependency={{ name: "judge0", circuitState: "closed", available: false }} />,
    );

    const label = within(container).getByText("Outage");
    expect(label.textContent?.trim()).toBe("Outage");
    for (const icon of Array.from(container.querySelectorAll("svg"))) {
      expect(icon.getAttribute("aria-hidden")).toBe("true");
    }
  });
});

describe("Status page badges and server details (AC-M2b)", () => {
  it("shows Outage for an unavailable dependency whose circuit is closed, and the raw state in Server details", async () => {
    await renderReadyStatusPage(
      withDependencies([
        { name: "judge0", circuitState: "closed", available: false },
        { name: "groq", circuitState: "half_open", available: true },
        { name: "openai", circuitState: "closed", available: true },
      ]),
    );

    expect(within(badgeRowFor("Code runner")).getByText("Outage")).toBeInTheDocument();
    expect(within(badgeRowFor("Code runner")).queryByText("Operational")).toBeNull();
    expect(within(badgeRowFor("AI hints")).getByText("Recovering")).toBeInTheDocument();
    expect(within(badgeRowFor("AI interviewer")).getByText("Operational")).toBeInTheDocument();

    const circuits = within(screen.getByLabelText("Dependency circuits"));
    const judge0Term = circuits.getByText("judge0");
    expect(judge0Term.nextElementSibling?.textContent).toBe("circuit closed");
    const groqTerm = circuits.getByText("groq");
    expect(groqTerm.nextElementSibling?.textContent).toBe("circuit half open");
  });

  it("shows Outage for an unavailable half open dependency, and the raw state in Server details", async () => {
    await renderReadyStatusPage(
      withDependencies([
        { name: "judge0", circuitState: "half_open", available: false },
        { name: "groq", circuitState: "closed", available: true },
        { name: "openai", circuitState: "closed", available: true },
      ]),
    );

    expect(within(badgeRowFor("Code runner")).getByText("Outage")).toBeInTheDocument();
    expect(within(badgeRowFor("Code runner")).queryByText("Recovering")).toBeNull();

    const circuits = within(screen.getByLabelText("Dependency circuits"));
    expect(circuits.getByText("judge0").nextElementSibling?.textContent).toBe("circuit half open");
  });
});

describe("Status page headline follows the worst badge (AC-M2a)", () => {
  it("reads Partial degradation when a badge reads Recovering, even if the server says ok", async () => {
    await renderReadyStatusPage(
      withDependencies([
        { name: "judge0", circuitState: "half_open", available: true },
        { name: "groq", circuitState: "closed", available: true },
        { name: "openai", circuitState: "closed", available: true },
      ]),
    );

    expect(screen.getByText("Partial degradation")).toBeInTheDocument();
    expect(screen.queryByText("All systems operational")).toBeNull();
  });

  it("reads Partial degradation when a badge reads Outage because the dependency is unavailable", async () => {
    await renderReadyStatusPage(
      withDependencies([
        { name: "judge0", circuitState: "closed", available: false },
        { name: "groq", circuitState: "closed", available: true },
        { name: "openai", circuitState: "closed", available: true },
      ]),
    );

    expect(screen.getByText("Partial degradation")).toBeInTheDocument();
    expect(screen.queryByText("All systems operational")).toBeNull();
  });

  it("counts an unknown reported service's badge too", async () => {
    await renderReadyStatusPage(
      withDependencies([
        { name: "judge0", circuitState: "closed", available: true },
        { name: "groq", circuitState: "closed", available: true },
        { name: "openai", circuitState: "closed", available: true },
        { name: "redis", circuitState: "half_open", available: true },
      ]),
    );

    expect(screen.getByText("Partial degradation")).toBeInTheDocument();
    expect(screen.queryByText("All systems operational")).toBeNull();
  });

  it("reads All systems operational when every badge is Operational and a known service is Not configured", async () => {
    await renderReadyStatusPage(
      withDependencies([{ name: "judge0", circuitState: "closed", available: true }]),
    );

    expect(within(servicesRegion()).getAllByText("Not configured")).toHaveLength(2);
    expect(screen.getByText("All systems operational")).toBeInTheDocument();
    expect(screen.queryByText("Partial degradation")).toBeNull();
  });

  it("reads Partial degradation with an Outage badge next to a Not configured one", async () => {
    await renderReadyStatusPage(
      withDependencies([
        { name: "judge0", circuitState: "closed", available: false },
        { name: "openai", circuitState: "closed", available: true },
      ]),
    );

    expect(within(servicesRegion()).getByText("Not configured")).toBeInTheDocument();
    expect(screen.getByText("Partial degradation")).toBeInTheDocument();
  });
});

describe("Status page run texts (AC-M2f)", () => {
  it("labels the daily tile Runs today and shows current.executionsToday", async () => {
    await renderReadyStatusPage(buildStatus());

    const counters = within(screen.getByRole("region", { name: "Live counters" }));
    expect(counters.queryByText("Executions today")).toBeNull();
    const label = counters.getByText("Runs today");
    expect(label.nextElementSibling?.textContent).toBe("17");
  });

  it("names the per-minute chart and its series after completed runs", async () => {
    await renderReadyStatusPage(buildStatus());

    expect(screen.queryByText("Executions per minute (24h)")).toBeNull();
    const title = screen.getByText("Completed runs per minute (24h)");
    const figure = title.closest("figure");
    expect(figure).not.toBeNull();
    const chart = within(figure as HTMLElement);
    expect(chart.getByRole("columnheader", { name: "completed runs" })).toBeInTheDocument();
    expect(chart.queryByRole("columnheader", { name: "executions" })).toBeNull();
  });

  it("names the latency chart Run latency (24h) and ends the line under it with completed runs", async () => {
    await renderReadyStatusPage(buildStatus());

    expect(screen.queryByText("Code execution latency (24h)")).toBeNull();
    expect(screen.getByText("Run latency (24h)")).toBeInTheDocument();

    const line = screen.getByText(
      (_content, element) =>
        element?.tagName === "P" && (element.textContent ?? "").startsWith("Since boot:"),
    );
    expect(line.textContent?.replace(/\s+/g, " ").trim()).toMatch(/across 31 completed runs$/);
  });

  it("uses the run wording for the empty latency text", async () => {
    await renderReadyStatusPage(
      buildStatus({
        current: { ...buildStatus().current, executionsToday: 0, executionLatency: null },
        history: [],
      }),
    );

    expect(
      screen.getByText("No runs recorded yet. Run some code to see latency here."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/No executions recorded yet/)).toBeNull();
  });
});
