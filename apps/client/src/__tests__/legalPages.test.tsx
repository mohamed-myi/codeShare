import { render, screen } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import type { ComponentType } from "react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { App } from "../App.js";
import { CONTACT_EMAIL, LEGAL_LAST_UPDATED, LOG_RETENTION_NOTE } from "../lib/siteConfig.js";
import { PrivacyPage } from "../pages/PrivacyPage.js";
import { TermsPage } from "../pages/TermsPage.js";
import { server } from "./mocks/server.js";

interface LegalPageCase {
  path: string;
  heading: string;
  Page: ComponentType;
}

const LEGAL_PAGES: LegalPageCase[] = [
  { path: "/privacy", heading: "Privacy", Page: PrivacyPage },
  { path: "/terms", heading: "Terms of Use", Page: TermsPage },
];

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

function renderPage(Page: ComponentType) {
  return render(
    <MemoryRouter>
      <Page />
    </MemoryRouter>,
  );
}

describe("legal page routes", () => {
  it("shows the invite gate on a gated route when access is locked", async () => {
    lockAccess();
    renderAppAt("/");

    expect(await screen.findByLabelText("Invite code")).toBeInTheDocument();
  });

  it.each(LEGAL_PAGES)("renders $path without the invite gate", async ({ path, heading }) => {
    lockAccess();
    renderAppAt(path);

    expect(await screen.findByRole("heading", { level: 1, name: heading })).toBeInTheDocument();
    expect(screen.queryByLabelText("Invite code")).not.toBeInTheDocument();
  });
});

describe.each(LEGAL_PAGES)("$heading page", ({ heading, Page }) => {
  it("has one h1 inside a main landmark and no skipped heading levels", () => {
    const { container } = renderPage(Page);

    const main = screen.getByRole("main");
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(main).toContainElement(screen.getByRole("heading", { level: 1, name: heading }));

    const levels = Array.from(container.querySelectorAll("h1, h2, h3, h4, h5, h6")).map((element) =>
      Number(element.tagName.slice(1)),
    );
    for (let index = 1; index < levels.length; index += 1) {
      expect(levels[index]).toBeLessThanOrEqual((levels[index - 1] ?? 1) + 1);
    }
  });

  it("links back to the home page", () => {
    renderPage(Page);

    expect(screen.getByRole("link", { name: "CodeShare" })).toHaveAttribute("href", "/");
  });

  it("shows the draft note with the last updated date", () => {
    renderPage(Page);

    expect(
      screen.getByText(`Draft. Not legal advice. Last updated: ${LEGAL_LAST_UPDATED}`),
    ).toBeInTheDocument();
  });

  it("shows the contact email from the site config", () => {
    renderPage(Page);

    expect(screen.getByRole("link", { name: CONTACT_EMAIL })).toHaveAttribute(
      "href",
      `mailto:${CONTACT_EMAIL}`,
    );
  });
});

describe("Privacy page details", () => {
  it("states the log retention from the site config", () => {
    renderPage(PrivacyPage);

    expect(
      screen.getByText(`Server logs are kept for ${LOG_RETENTION_NOTE}.`, { exact: false }),
    ).toBeInTheDocument();
  });

  it("discloses Redis Cloud and that hosting logs can show room codes", () => {
    renderPage(PrivacyPage);

    // AC-L1b: the fonts are self-hosted, so the Google Fonts line is gone.
    expect(screen.queryByText(/Google Fonts/)).not.toBeInTheDocument();
    expect(
      screen.getByText(/Rooms, with your display name and code, are kept in Redis Cloud/),
    ).toBeVisible();
    expect(screen.getByText(/request logs can still show them/)).toBeVisible();
  });
});
