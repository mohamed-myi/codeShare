import type { StatusResponse } from "@codeshare/shared";
import { render, screen } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { StatusPage } from "../pages/StatusPage.js";
import { server } from "./mocks/server.js";

// Status page version label (longrun live-test-fixes, task b07-status-legal): AC-L16a.

const FULL_HASH = "0123456789abcdef0123456789abcdef01234567";

function buildStatus(version: string): StatusResponse {
  return {
    status: "ok",
    uptimeSeconds: 93_784,
    version,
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
    dependencies: [{ name: "judge0", circuitState: "closed", available: true }],
    counters: {
      roomsCreatedToday: 12,
      hintsDeliveredToday: 4,
      interviewerInterventionsToday: 9,
      scorecardsGeneratedToday: 2,
      rateLimitRejectionsToday: 1,
    },
    history: [],
  };
}

async function renderWithVersion(version: string) {
  server.use(http.get("/api/status", () => HttpResponse.json(buildStatus(version))));
  const view = render(
    <MemoryRouter>
      <StatusPage />
    </MemoryRouter>,
  );
  await screen.findByText(/up 1d 2h/);
  return view;
}

/** Text that is rendered on the page, without attribute values. */
function visibleText(container: HTMLElement): string {
  return container.textContent ?? "";
}

describe("Status page version (AC-L16a)", () => {
  it("shows a 40-character commit hash as its first 7 characters", async () => {
    const { container } = await renderWithVersion(FULL_HASH);

    const text = visibleText(container);
    expect(text).toContain("0123456");
    expect(text).not.toContain(FULL_HASH);
    expect(text).not.toContain("01234567");
  });

  it("keeps the full commit hash in a tooltip on the short version", async () => {
    const { container } = await renderWithVersion(FULL_HASH);

    const withTooltip = container.querySelector(`[title="${FULL_HASH}"]`);
    expect(withTooltip, "an element with the full hash as its title").not.toBeNull();
    expect(withTooltip?.textContent ?? "").toContain("0123456");
    expect(withTooltip?.textContent ?? "").not.toContain(FULL_HASH);
  });

  it("shortens only a 40-character hex hash and shows any other version as it is", async () => {
    const cases: Array<[string, string]> = [
      [FULL_HASH, "0123456"],
      ["abc1234", "abc1234"],
      ["v1.4.2", "v1.4.2"],
      [FULL_HASH.slice(0, 39), FULL_HASH.slice(0, 39)],
      [`${FULL_HASH}8`, `${FULL_HASH}8`],
      [`${FULL_HASH.slice(0, 39)}z`, `${FULL_HASH.slice(0, 39)}z`],
    ];

    for (const [version, shown] of cases) {
      const view = await renderWithVersion(version);
      const text = visibleText(view.container);
      expect(text, `version ${version}`).toContain(shown);
      if (shown !== version) {
        expect(text, `version ${version}`).not.toContain(version);
      }
      view.unmount();
    }
  });
});
