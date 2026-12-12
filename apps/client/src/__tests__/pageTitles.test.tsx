// Acceptance tests for longrun ux-fixes task t27-titles-labels.
// AC-F70: each page has its own document title. This file covers the pages reached
// through the App routes (Home, Join, Status, Privacy, Terms and Page not found).
// The Problems and Solver titles are in pageTitlesRoom.test.tsx.

import type { StatusResponse } from "@codeshare/shared";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it } from "vitest";
import { App } from "../App.js";
import { server } from "./mocks/server.js";

const STALE_TITLE = "stale title from an earlier page";

const STATUS: StatusResponse = {
  status: "ok",
  uptimeSeconds: 3_600,
  version: "abc1234",
  startedAt: "2026-07-16T12:00:00.000Z",
  current: {
    timestamp: "2026-07-17T12:00:00.000Z",
    activeRooms: 1,
    socketConnections: 2,
    yjsConnections: 2,
    executionsToday: 3,
    executionLatency: { p50: 800, p95: 2000, p99: 4000, count: 3 },
    heapUsedMB: 60,
    rssMB: 120,
    eventLoopLagMs: 1,
  },
  dependencies: [{ name: "judge0", circuitState: "closed", available: true }],
  counters: {
    roomsCreatedToday: 1,
    hintsDeliveredToday: 0,
    interviewerInterventionsToday: 0,
    scorecardsGeneratedToday: 0,
    rateLimitRejectionsToday: 0,
  },
  history: [],
};

function renderAppAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

async function expectTitle(title: string) {
  await waitFor(() => expect(document.title).toBe(title));
}

beforeEach(() => {
  document.title = STALE_TITLE;
  sessionStorage.clear();
  server.use(http.get("*/api/status", () => HttpResponse.json(STATUS)));
});

describe("AC-F70: page titles on the App routes", () => {
  it('titles Home "CodeShare"', async () => {
    renderAppAt("/");

    await screen.findByRole("main");
    await expectTitle("CodeShare");
  });

  it('titles the Join page "Join room <code> | CodeShare"', async () => {
    renderAppAt("/room/abc-xyz");

    await expectTitle("Join room abc-xyz | CodeShare");
  });

  it("uses the room code from the URL in the Join page title", async () => {
    renderAppAt("/room/qrs-tuv");

    await expectTitle("Join room qrs-tuv | CodeShare");
  });

  it('titles the Status page "Status | CodeShare"', async () => {
    renderAppAt("/status");

    await screen.findByText("All systems operational");
    await expectTitle("Status | CodeShare");
  });

  it('keeps "Status | CodeShare" when the status request fails', async () => {
    server.use(http.get("*/api/status", () => new HttpResponse(null, { status: 500 })));
    renderAppAt("/status");

    await screen.findByText(/Unable to load status/i);
    await expectTitle("Status | CodeShare");
  });

  it('titles the Privacy page "Privacy | CodeShare"', async () => {
    renderAppAt("/privacy");

    await screen.findByRole("heading", { level: 1, name: "Privacy" });
    await expectTitle("Privacy | CodeShare");
  });

  it('titles the Terms page "Terms | CodeShare"', async () => {
    renderAppAt("/terms");

    await screen.findByRole("heading", { level: 1, name: "Terms of Use" });
    await expectTitle("Terms | CodeShare");
  });

  it.each([
    "/no-such-page",
    "/room/abc-xyz/extra/deep",
  ])('titles an unknown URL "Page not found | CodeShare" at %s', async (path) => {
    renderAppAt(path);

    await screen.findByRole("heading", { name: "Page not found" });
    await expectTitle("Page not found | CodeShare");
  });

  it("changes the title when the person moves to another page", async () => {
    const user = userEvent.setup();
    const { container } = renderAppAt("/status");

    await screen.findByText("All systems operational");
    await expectTitle("Status | CodeShare");

    const footer = container.querySelector("footer");
    expect(footer).toBeInstanceOf(HTMLElement);
    await user.click(within(footer as HTMLElement).getByRole("link", { name: "Privacy" }));

    await screen.findByRole("heading", { level: 1, name: "Privacy" });
    await expectTitle("Privacy | CodeShare");

    const nextFooter = container.querySelector("footer");
    await user.click(within(nextFooter as HTMLElement).getByRole("link", { name: "Terms" }));

    await screen.findByRole("heading", { level: 1, name: "Terms of Use" });
    await expectTitle("Terms | CodeShare");
  });

  it("gives every page a different title", async () => {
    const seen = new Map<string, string>();
    const pages: Array<{ path: string; ready: () => Promise<unknown> }> = [
      { path: "/", ready: () => screen.findByRole("main") },
      { path: "/room/abc-xyz", ready: () => screen.findByRole("main") },
      { path: "/status", ready: () => screen.findByText("All systems operational") },
      { path: "/privacy", ready: () => screen.findByRole("heading", { level: 1 }) },
      { path: "/terms", ready: () => screen.findByRole("heading", { level: 1 }) },
      { path: "/missing", ready: () => screen.findByRole("heading", { name: "Page not found" }) },
    ];
    for (const page of pages) {
      document.title = STALE_TITLE;
      const view = renderAppAt(page.path);
      await page.ready();
      await waitFor(() => expect(document.title).not.toBe(STALE_TITLE));
      seen.set(page.path, document.title);
      view.unmount();
    }
    expect(new Set(seen.values()).size).toBe(pages.length);
  });
});
