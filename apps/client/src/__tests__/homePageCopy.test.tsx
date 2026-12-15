import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { HomePage } from "../pages/HomePage.js";

function renderHomePage() {
  return render(
    <MemoryRouter>
      <HomePage />
    </MemoryRouter>,
  );
}

/** Text shown for a mode option: its own text, its label (for inputs) and its description. */
function optionText(el: HTMLElement): string {
  const parts: string[] = [el.textContent ?? ""];
  if (el instanceof HTMLInputElement && el.labels) {
    for (const label of Array.from(el.labels)) parts.push(label.textContent ?? "");
  }
  const describedBy = el.getAttribute("aria-describedby");
  if (describedBy) {
    for (const id of describedBy.split(/\s+/)) {
      const target = document.getElementById(id);
      if (target) parts.push(target.textContent ?? "");
    }
  }
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

/** A mode choice may be a listbox option or a radio button. */
function findModeOption(name: RegExp): HTMLElement {
  const matches = [
    ...screen.queryAllByRole("option", { name }),
    ...screen.queryAllByRole("radio", { name }),
  ];
  expect(matches, `a mode option named ${String(name)}`).toHaveLength(1);
  return matches[0] as HTMLElement;
}

async function getModeOptions(): Promise<{ collaboration: HTMLElement; interview: HTMLElement }> {
  const user = userEvent.setup();
  const combo = screen.queryByRole("combobox", { name: /room mode/i });
  if (combo) await user.click(combo);
  return {
    collaboration: findModeOption(/^Collaboration/),
    interview: findModeOption(/^Interview/),
  };
}

function extraWords(text: string, label: string): string {
  return text.replace(label, "").replace(/\s+/g, " ").trim();
}

describe("Home copy (AC-F13)", () => {
  it("shows the line under the title", () => {
    renderHomePage();
    const hero = screen.getByTestId("home-hero");
    expect(
      within(hero).getByText("Python, 150 NeetCode problems, AI interviewer"),
    ).toBeInTheDocument();
  });

  it("keeps the title line below the CodeShare heading", () => {
    renderHomePage();
    const hero = screen.getByTestId("home-hero");
    const heading = within(hero).getByRole("heading", { level: 1, name: "CodeShare" });
    const line = within(hero).getByText("Python, 150 NeetCode problems, AI interviewer");
    expect(heading.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows a description line under the Collaboration mode option", async () => {
    renderHomePage();
    const { collaboration } = await getModeOptions();
    const extra = extraWords(optionText(collaboration), "Collaboration");
    expect(extra.split(" ").length).toBeGreaterThanOrEqual(2);
  });

  it("shows a description line under the Interview mode option", async () => {
    renderHomePage();
    const { interview } = await getModeOptions();
    const extra = extraWords(optionText(interview), "Interview");
    expect(extra.split(" ").length).toBeGreaterThanOrEqual(2);
  });

  it("gives the two modes different descriptions", async () => {
    renderHomePage();
    const { collaboration, interview } = await getModeOptions();
    const a = extraWords(optionText(collaboration), "Collaboration");
    const b = extraWords(optionText(interview), "Interview");
    expect(a.length).toBeGreaterThan(0);
    expect(b.length).toBeGreaterThan(0);
    expect(a).not.toBe(b);
  });
});

describe("Home wordmark (AC-F71)", () => {
  it("does not render the CS mark", () => {
    renderHomePage();
    expect(screen.queryByText("CS", { exact: true })).toBeNull();
  });

  it("shows a CodeShare text wordmark in addition to the page heading", () => {
    renderHomePage();
    const matches = screen.getAllByText("CodeShare", { exact: true });
    const wordmarks = matches.filter((el) => !el.closest("h1"));
    expect(wordmarks.length).toBeGreaterThanOrEqual(1);
    expect(wordmarks[0]?.closest('[data-testid="home-hero"]')).toBeNull();
  });
});

describe("Home phone padding (AC-F81)", () => {
  const PT_RE = /^(pt|py|p)-(\d+(?:\.\d+)?)$/;
  const PREFIXED_PT_RE = /^(sm|md|lg):(pt|py|p)-(\d+(?:\.\d+)?)$/;

  it("uses a smaller top padding at phone width than at larger widths", () => {
    renderHomePage();
    const hero = screen.getByTestId("home-hero");
    const container = hero.parentElement;
    expect(container).not.toBeNull();
    const classes = (container?.className ?? "").split(/\s+/);

    const base = classes.map((c) => PT_RE.exec(c)).find((m) => m !== null);
    expect(base, "an unprefixed top padding class on the hero grid").toBeTruthy();
    const baseValue = Number(base?.[2]);
    // The old phone padding was pt-24; it must be reduced.
    expect(baseValue).toBeLessThan(24);

    const prefixed = classes
      .map((c) => PREFIXED_PT_RE.exec(c))
      .filter((m): m is RegExpExecArray => m !== null)
      .map((m) => Number(m[3]));
    expect(prefixed.length).toBeGreaterThanOrEqual(1);
    expect(Math.max(...prefixed)).toBeGreaterThan(baseValue);
  });
});

describe("Home tabs keyboard support (AC-F73)", () => {
  it("each tab has aria-controls", () => {
    renderHomePage();
    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(2);
    for (const tab of tabs) {
      expect(tab.getAttribute("aria-controls")).toBeTruthy();
      const panel = document.getElementById(tab.getAttribute("aria-controls") ?? "");
      expect(panel).toHaveAttribute("aria-labelledby", tab.id);
      expect(panel).toHaveAttribute("role", "tabpanel");
      expect(panel?.hidden).toBe(tab.getAttribute("aria-selected") === "false");
    }
    const ids = tabs.map((t) => t.getAttribute("aria-controls"));
    expect(ids[0]).not.toBe(ids[1]);
  });

  it("the selected tab controls a rendered tabpanel", async () => {
    renderHomePage();
    const create = screen.getByRole("tab", { name: "Create room" });
    const panel = document.getElementById(create.getAttribute("aria-controls") ?? "");
    expect(panel).not.toBeNull();
    expect(panel?.getAttribute("role")).toBe("tabpanel");
    expect(screen.getByRole("tabpanel")).toBe(panel);

    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: "Join room" }));
    const join = screen.getByRole("tab", { name: "Join room" });
    const joinPanel = document.getElementById(join.getAttribute("aria-controls") ?? "");
    expect(joinPanel).not.toBeNull();
    expect(joinPanel?.getAttribute("role")).toBe("tabpanel");
    expect(within(joinPanel as HTMLElement).getByTestId("room-code-input")).toBeInTheDocument();
  });

  it("ArrowRight moves focus from Create room to Join room", async () => {
    renderHomePage();
    const user = userEvent.setup();
    const create = screen.getByRole("tab", { name: "Create room" });
    create.focus();
    expect(create).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "Join room" })).toHaveFocus();
  });

  it("ArrowLeft moves focus from Join room back to Create room", async () => {
    renderHomePage();
    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: "Join room" }));
    const join = screen.getByRole("tab", { name: "Join room" });
    join.focus();
    await user.keyboard("{ArrowLeft}");
    expect(screen.getByRole("tab", { name: "Create room" })).toHaveFocus();
  });
});
