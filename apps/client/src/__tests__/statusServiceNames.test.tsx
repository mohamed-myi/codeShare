import type { StatusDependency } from "@codeshare/shared";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LegalSection } from "../components/legal/LegalPage.tsx";
import { DependencyBadge, serviceNamesFor } from "../components/status/DependencyBadge.tsx";

function renderBadge(dependency: StatusDependency) {
  return render(<DependencyBadge dependency={dependency} />);
}

describe("serviceNamesFor", () => {
  it("maps known dependency ids to friendly names", () => {
    expect(serviceNamesFor("judge0")).toEqual(["Code runner"]);
    expect(serviceNamesFor("openai")).toEqual(["AI hints", "AI interviewer"]);
  });

  it("falls back to the raw id for an unknown dependency", () => {
    expect(serviceNamesFor("redis")).toEqual(["redis"]);
  });
});

describe("DependencyBadge", () => {
  it("shows one state label for a dependency that backs two features", () => {
    renderBadge({ name: "openai", circuitState: "half_open", available: false });

    expect(screen.getByText("AI hints")).toBeInTheDocument();
    expect(screen.getByText("AI interviewer")).toBeInTheDocument();
    expect(screen.getAllByText("Recovering")).toHaveLength(1);
    expect(screen.queryByText("openai")).toBeNull();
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
