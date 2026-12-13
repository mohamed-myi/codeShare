import type { StatusResponse } from "@codeshare/shared";
import { render, screen, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { LegalSection } from "../components/legal/LegalPage.tsx";
import {
  DependencyBadge,
  type ServiceDependency,
  serviceNamesFor,
  withKnownServices,
} from "../components/status/DependencyBadge.tsx";
import { PrivacyPage } from "../pages/PrivacyPage.tsx";
import { StatusPage } from "../pages/StatusPage.tsx";
import { TermsPage } from "../pages/TermsPage.tsx";
import { server } from "./mocks/server.js";

function renderBadge(dependency: ServiceDependency) {
  return render(<DependencyBadge dependency={dependency} />);
}

describe("serviceNamesFor", () => {
  it("maps known dependency ids to friendly names", () => {
    expect(serviceNamesFor("judge0")).toEqual(["Code runner"]);
    expect(serviceNamesFor("groq")).toEqual(["AI hints"]);
    expect(serviceNamesFor("openai")).toEqual(["AI interviewer"]);
  });

  it("falls back to the raw id for an unknown dependency", () => {
    expect(serviceNamesFor("redis")).toEqual(["redis"]);
    expect(serviceNamesFor("toString")).toEqual(["toString"]);
  });
});

describe("withKnownServices", () => {
  it("lists every known service in order and marks unreported ones not configured", () => {
    expect(
      withKnownServices([
        { name: "openai", circuitState: "open", available: false },
        { name: "redis", circuitState: "closed", available: true },
      ]),
    ).toEqual([
      { name: "judge0", circuitState: "not_configured" },
      { name: "groq", circuitState: "not_configured" },
      { name: "openai", circuitState: "open", available: false },
      { name: "redis", circuitState: "closed", available: true },
    ]);
  });

  it("keeps the reported state of each configured service", () => {
    const groq = { name: "groq", circuitState: "half_open", available: false } as const;
    expect(withKnownServices([groq])).toContainEqual(groq);
  });
});

describe("DependencyBadge", () => {
  it("shows AI hints with the groq state and the interviewer with the openai state", () => {
    const groq = renderBadge({ name: "groq", circuitState: "open", available: false });
    expect(within(groq.container).getByText("AI hints")).toBeInTheDocument();
    expect(within(groq.container).getByText("Outage")).toBeInTheDocument();
    expect(within(groq.container).queryByText("AI interviewer")).toBeNull();
    expect(within(groq.container).queryByText("groq")).toBeNull();
    groq.unmount();

    const openai = renderBadge({ name: "openai", circuitState: "half_open", available: false });
    expect(within(openai.container).getByText("AI interviewer")).toBeInTheDocument();
    expect(within(openai.container).getAllByText("Recovering")).toHaveLength(1);
    expect(within(openai.container).queryByText("AI hints")).toBeNull();
    expect(within(openai.container).queryByText("openai")).toBeNull();
  });

  it("shows a known service the server didn't report as not configured", () => {
    renderBadge({ name: "groq", circuitState: "not_configured" });

    expect(screen.getByText("AI hints")).toBeInTheDocument();
    expect(screen.getByText("Not configured")).toBeInTheDocument();
  });

  it("shows the raw id when no friendly name is known", () => {
    renderBadge({ name: "redis", circuitState: "closed", available: true });

    expect(screen.getByText("redis")).toBeInTheDocument();
    expect(screen.getByText("Operational")).toBeInTheDocument();
  });
});

describe("LegalSection", () => {
  it("caps its own text width at 70ch and uses a 16px medium heading", () => {
    render(
      <LegalSection title="Data">
        <p>Body</p>
      </LegalSection>,
    );

    const heading = screen.getByRole("heading", { level: 2, name: "Data" });
    expect(heading).toHaveClass("text-base", "font-medium");
    expect(heading.closest("section")).toHaveClass("max-w-[70ch]");
  });
});

describe.each([
  { name: "Privacy", Page: PrivacyPage },
  { name: "Terms", Page: TermsPage },
])("$name page text width", ({ Page }) => {
  it("caps every paragraph and list item in main at 70ch, including text outside sections", () => {
    render(
      <MemoryRouter>
        <Page />
      </MemoryRouter>,
    );

    const main = screen.getByRole("main");
    const blocks = Array.from(main.querySelectorAll("p, li"));
    expect(blocks.length).toBeGreaterThan(0);
    for (const block of blocks) {
      const capped = block.closest(".max-w-\\[70ch\\]");
      expect(capped, block.textContent?.slice(0, 40)).not.toBeNull();
      expect(main.contains(capped)).toBe(true);
    }
  });
});

describe("Status page services", () => {
  it("pairs AI hints with groq and the AI interviewer with openai", async () => {
    const status: StatusResponse = {
      status: "degraded",
      uptimeSeconds: 60,
      version: "abc1234",
      startedAt: "2026-07-17T11:59:00.000Z",
      current: {
        timestamp: "2026-07-17T12:00:00.000Z",
        activeRooms: 0,
        socketConnections: 0,
        yjsConnections: 0,
        executionsToday: 0,
        executionLatency: null,
        heapUsedMB: 50,
        rssMB: 100,
        eventLoopLagMs: 1,
      },
      dependencies: [
        { name: "judge0", circuitState: "closed", available: true },
        { name: "groq", circuitState: "open", available: false },
        { name: "openai", circuitState: "closed", available: true },
      ],
      counters: {
        roomsCreatedToday: 0,
        hintsDeliveredToday: 0,
        interviewerInterventionsToday: 0,
        scorecardsGeneratedToday: 0,
        rateLimitRejectionsToday: 0,
      },
      history: [],
    };
    server.use(http.get("/api/status", () => HttpResponse.json(status)));
    render(
      <MemoryRouter>
        <StatusPage />
      </MemoryRouter>,
    );

    const services = await screen.findByRole("region", { name: "Services" });
    const hintsRow = within(services).getByText("AI hints").closest("div");
    const interviewerRow = within(services).getByText("AI interviewer").closest("div");
    expect(hintsRow).not.toBe(interviewerRow);
    expect(within(hintsRow as HTMLElement).getByText("Outage")).toBeInTheDocument();
    expect(within(interviewerRow as HTMLElement).getByText("Operational")).toBeInTheDocument();
    expect(within(services).queryByText(/groq|openai/i)).toBeNull();
  });
});
