import type { StatusResponse } from "@codeshare/shared";
import { render, screen, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { StatusPage } from "../pages/StatusPage.js";
import { server } from "./mocks/server.js";

function buildStatus(overrides?: Partial<StatusResponse>): StatusResponse {
  return {
    status: "ok",
    uptimeSeconds: 93_784, // 1d 2h 3m
    version: "abc1234",
    startedAt: "2026-07-16T12:00:00.000Z",
    current: {
      timestamp: "2026-07-17T12:00:00.000Z",
      activeRooms: 4,
      socketConnections: 7,
      yjsConnections: 6,
      executionsToday: 42,
      executionLatency: { p50: 850, p95: 2100, p99: 4200, count: 42 },
      heapUsedMB: 61.2,
      rssMB: 130.4,
      eventLoopLagMs: 1.4,
    },
    dependencies: [
      { name: "judge0", circuitState: "closed", available: true },
      { name: "openai", circuitState: "open", available: false },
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

function mockStatus(response: StatusResponse | null, status = 200) {
  server.use(
    http.get("/api/status", () => {
      if (response === null) {
        return new HttpResponse(null, { status });
      }
      return HttpResponse.json(response);
    }),
  );
}

function renderStatusPage() {
  return render(
    <MemoryRouter>
      <StatusPage />
    </MemoryRouter>,
  );
}

describe("StatusPage", () => {
  it("renders live counters and uptime after loading", async () => {
    mockStatus(buildStatus());
    renderStatusPage();

    await waitFor(() => {
      // The default fixture reports openai with an open circuit (AC-M2a).
      expect(screen.getByText("Partial degradation")).toBeDefined();
    });

    expect(screen.getByText("Active rooms")).toBeDefined();
    expect(screen.getByText("42")).toBeDefined(); // executions today
    expect(screen.getByText(/1d 2h/)).toBeDefined(); // uptime
  });

  it("shows degraded banner when a dependency circuit is open", async () => {
    mockStatus(buildStatus({ status: "degraded" }));
    renderStatusPage();

    await waitFor(() => {
      expect(screen.getByText("Partial degradation")).toBeDefined();
    });
  });

  it("shows Partial degradation when a dependency is half open", async () => {
    mockStatus(
      buildStatus({
        dependencies: [
          { name: "judge0", circuitState: "half_open", available: true },
          { name: "groq", circuitState: "closed", available: true },
          { name: "openai", circuitState: "closed", available: true },
        ],
      }),
    );
    renderStatusPage();

    await waitFor(() => {
      expect(screen.getByText("Partial degradation")).toBeDefined();
    });
    expect(screen.getByText("Recovering")).toBeDefined();
  });

  it("shows Outage for a closed circuit whose dependency is unavailable", async () => {
    mockStatus(
      buildStatus({
        dependencies: [{ name: "judge0", circuitState: "closed", available: false }],
      }),
    );
    renderStatusPage();

    await waitFor(() => {
      expect(screen.getByText("Outage")).toBeDefined();
    });
    expect(screen.queryByText("Operational")).toBeNull();
    expect(screen.getByText("Partial degradation")).toBeDefined();
  });

  it("keeps All systems operational when a known service is not configured", async () => {
    mockStatus(
      buildStatus({
        status: "degraded",
        dependencies: [
          { name: "judge0", circuitState: "closed", available: true },
          { name: "groq", circuitState: "closed", available: true },
        ],
      }),
    );
    renderStatusPage();

    await waitFor(() => {
      expect(screen.getByText("All systems operational")).toBeDefined();
    });
    expect(screen.getByText("Not configured")).toBeDefined();
  });

  it("names the run tile and charts after what they count (AC-M2f)", async () => {
    mockStatus(buildStatus());
    renderStatusPage();

    await waitFor(() => {
      expect(screen.getByText("Runs today")).toBeDefined();
    });
    expect(screen.getByText("Run latency (24h)")).toBeDefined();
    expect(screen.getByText("Completed runs per minute (24h)")).toBeDefined();
    expect(screen.getByText(/across 42 completed runs/)).toBeDefined();
  });

  it("renders a labeled badge per dependency, not color alone", async () => {
    mockStatus(buildStatus());
    renderStatusPage();

    await waitFor(() => {
      expect(screen.getByText("judge0")).toBeDefined();
    });
    expect(screen.getByText("Operational")).toBeDefined();
    expect(screen.getByText("Outage")).toBeDefined();
    expect(screen.getByText("openai")).toBeDefined();
  });

  it("renders execution latency percentiles", async () => {
    mockStatus(buildStatus());
    renderStatusPage();

    await waitFor(() => {
      expect(screen.getAllByText(/p95/i).length).toBeGreaterThan(0);
    });
    expect(screen.getByText(/p99 4200ms/)).toBeDefined();
  });

  it("offers an accessible data table alternative for the latency chart", async () => {
    mockStatus(buildStatus());
    renderStatusPage();

    await waitFor(() => {
      expect(screen.getAllByText(/View as table/i).length).toBeGreaterThan(0);
    });
  });

  it("shows an error state when the status endpoint fails", async () => {
    mockStatus(null, 500);
    renderStatusPage();

    await waitFor(() => {
      expect(screen.getByText(/Unable to load status/i)).toBeDefined();
    });
  });

  it("rejects malformed status payloads instead of rendering garbage", async () => {
    server.use(http.get("/api/status", () => HttpResponse.json({ junk: true })));
    renderStatusPage();

    await waitFor(() => {
      expect(screen.getByText(/Unable to load status/i)).toBeDefined();
    });
  });
});
