import type { StatusResponse } from "@codeshare/shared";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { App } from "../App.js";
import { server } from "./mocks/server.js";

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

function mockStatus() {
  server.use(http.get("*/api/status", () => HttpResponse.json(STATUS)));
}

function lockAccess() {
  server.use(http.get("*/api/access/session", () => HttpResponse.json({ authenticated: false })));
}

function renderAppAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

function getFooter(container: HTMLElement): HTMLElement {
  const footer = container.querySelector("footer");
  if (!(footer instanceof HTMLElement)) {
    throw new Error("expected a footer element");
  }
  return footer;
}

describe("AC-F11: not-found page", () => {
  it.each([
    "/no-such-page",
    "/room/abc-xyz/extra/deep",
    "/problems",
  ])("shows Page not found with a link to Home at %s", async (path) => {
    renderAppAt(path);

    expect(await screen.findByRole("heading", { name: "Page not found" })).toBeInTheDocument();
    const homeLink = screen.getByRole("link", { name: /home/i });
    expect(homeLink).toHaveAttribute("href", "/");
  });

  it("moves lost focus to the page start on Home navigation", async () => {
    renderAppAt("/no-such-path");
    await userEvent.setup().click(await screen.findByRole("link", { name: "Go to Home" }));
    await waitFor(() => expect(document.getElementById("page-start")).toHaveFocus());
  });
  it("does not show the not-found page on a known route", async () => {
    renderAppAt("/privacy");

    expect(await screen.findByRole("heading", { level: 1, name: "Privacy" })).toBeInTheDocument();
    expect(screen.queryByText("Page not found")).not.toBeInTheDocument();
  });

  it("does not show the not-found page on the home route", async () => {
    renderAppAt("/");

    expect(await screen.findByRole("main")).toBeInTheDocument();
    expect(screen.queryByText("Page not found")).not.toBeInTheDocument();
  });
});

describe("AC-F80: footer on legal and Status pages", () => {
  const FOOTER_LINKS = [
    { name: "Home", href: "/" },
    { name: "Privacy", href: "/privacy" },
    { name: "Terms", href: "/terms" },
    { name: "Status", href: "/status" },
  ];

  it.each([
    { path: "/privacy", heading: "Privacy" },
    { path: "/terms", heading: "Terms of Use" },
    { path: "/status", heading: null },
  ])("renders a footer with Home, Privacy, Terms and Status links on $path", async ({
    path,
    heading,
  }) => {
    mockStatus();
    const { container } = renderAppAt(path);

    if (heading) {
      await screen.findByRole("heading", { level: 1, name: heading });
    } else {
      await screen.findByText("All systems operational");
    }

    const footer = getFooter(container);
    for (const link of FOOTER_LINKS) {
      expect(within(footer).getByRole("link", { name: link.name })).toHaveAttribute(
        "href",
        link.href,
      );
    }
  });

  it("keeps the footer on the Status page when the status request fails", async () => {
    server.use(http.get("*/api/status", () => new HttpResponse(null, { status: 500 })));
    const { container } = renderAppAt("/status");

    await screen.findByText(/Unable to load status/i);
    const footer = getFooter(container);
    expect(within(footer).getByRole("link", { name: "Home" })).toHaveAttribute("href", "/");
    expect(within(footer).getByRole("link", { name: "Status" })).toHaveAttribute("href", "/status");
  });
});

describe("AC-F83: skip link and main landmark", () => {
  it("puts the Status page content in a main element", async () => {
    mockStatus();
    renderAppAt("/status");

    await screen.findByText("All systems operational");
    const main = screen.getByRole("main");
    expect(main).toContainElement(screen.getByText("All systems operational"));
  });

  async function waitForPage(path: string) {
    if (path === "/status") {
      await screen.findByText("All systems operational");
      return;
    }
    await screen.findByRole("main");
    await waitFor(() => expect(screen.queryByText("Loading...")).not.toBeInTheDocument());
  }

  it.each([
    "/",
    "/room/abc-xyz",
    "/status",
    "/privacy",
    "/terms",
    "/no-such-page",
  ])("makes Skip to content the first focusable element and moves focus to main on %s", async (path) => {
    mockStatus();
    const user = userEvent.setup();
    renderAppAt(path);
    await waitForPage(path);

    await user.tab();
    const skipLink = screen.getByRole("link", { name: "Skip to content" });
    expect(skipLink).toHaveFocus();

    await user.keyboard("{Enter}");
    const main = screen.getAllByRole("main")[0];
    expect(main).toHaveFocus();
  });

  it("shows the skip link first on the invite gate when access is locked", async () => {
    lockAccess();
    const user = userEvent.setup();
    renderAppAt("/");
    await screen.findByLabelText("Invite code");

    await user.tab();
    expect(screen.getByRole("link", { name: "Skip to content" })).toHaveFocus();

    await user.keyboard("{Enter}");
    expect(screen.getAllByRole("main")[0]).toHaveFocus();
  });

  it("renders exactly one skip link per page", async () => {
    mockStatus();
    renderAppAt("/privacy");
    await screen.findByRole("heading", { level: 1, name: "Privacy" });

    expect(screen.getAllByRole("link", { name: "Skip to content" })).toHaveLength(1);
  });
});
