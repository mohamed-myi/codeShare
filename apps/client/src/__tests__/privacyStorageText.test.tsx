import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { PrivacyPage } from "../pages/PrivacyPage.js";

function renderPrivacy() {
  return render(
    <MemoryRouter>
      <PrivacyPage />
    </MemoryRouter>,
  );
}

function normalize(text: string | null | undefined): string {
  return (text ?? "").replace(/\s+/g, " ").trim();
}

function sectionElement(title: string): HTMLElement {
  const section = screen.getByRole("heading", { level: 2, name: title }).closest("section");
  if (!section) {
    throw new Error(`No section for heading ${title}`);
  }
  return section;
}

function sectionText(title: string): string {
  return normalize(sectionElement(title).textContent);
}

const ROOMS_AND_CODE_TEXT =
  "Rooms and the code typed in them are kept in Redis Cloud, a hosted database service, so a server restart doesn't end a room. By default, a room and everything in it are deleted within about 1 hour after the last person leaves. A room that no one joins is deleted within about 1 hour after it's created. CodeShare doesn't keep your code after the room is deleted.";

describe("Privacy page: fonts (AC-L1b)", () => {
  it("no longer says pages request fonts from Google Fonts", () => {
    const { container } = renderPrivacy();
    const text = normalize(container.textContent);

    expect(text).not.toContain(
      "Pages request fonts from Google Fonts, which sends your IP address to Google.",
    );
    expect(text).not.toMatch(/Google Fonts/);
  });
});

describe("Privacy page: where rooms are kept (AC-XC10)", () => {
  it("the Rooms and code section reads the Redis Cloud retention text", () => {
    renderPrivacy();

    expect(sectionText("Rooms and code")).toContain(ROOMS_AND_CODE_TEXT);
  });

  it("No accounts says the display name is kept with the room until the room is deleted", () => {
    renderPrivacy();
    const text = sectionText("No accounts");

    expect(text).toContain("The server keeps it with the room until the room is deleted.");
    expect(text).not.toContain(
      "The server keeps it in memory with the room and doesn't save it to the database.",
    );
  });

  it("Third-party services lists Redis Cloud", () => {
    renderPrivacy();
    const items = within(sectionElement("Third-party services"))
      .getAllByRole("listitem")
      .map((item) => normalize(item.textContent));

    expect(items).toContain(
      "Rooms, with your display name and code, are kept in Redis Cloud, a hosted database service.",
    );
  });

  it("no sentence says rooms are only in server memory or that a restart ends every room", () => {
    const { container } = renderPrivacy();
    const text = normalize(container.textContent);

    expect(text).not.toMatch(/only kept in server memory/i);
    expect(text).not.toMatch(/in server memory/i);
    expect(text).not.toMatch(/server restart ends every room/i);
    expect(text).not.toMatch(/restart ends (every|all) rooms?/i);
  });
});

it("explains which room details and preferences the browser saves", () => {
  renderPrivacy();
  const text = sectionText("Browser storage");
  expect(text).toContain("for each room");
  expect(text).toContain("search and filters");
  expect(text).toContain("theme and selected results tab");
  expect(text).not.toContain("panel layout");
});
