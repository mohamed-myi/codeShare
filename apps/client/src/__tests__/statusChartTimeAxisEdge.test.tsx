import { fireEvent, render, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TimeSeriesChart } from "../components/status/TimeSeriesChart.tsx";

// Edge cases for the status chart time axis (task b07-status-legal): AC-L17b and AC-XB6.

function localIso(day: number, hours: number, minutes: number): string {
  return new Date(2026, 11, day, hours, minutes).toISOString();
}

function renderChart(timestamps: string[], points: Array<number | null>) {
  return render(
    <TimeSeriesChart
      title="Runs"
      unit=""
      timestamps={timestamps}
      series={[{ name: "runs", color: "var(--color-info)", points }]}
    />,
  );
}

function lineXs(container: HTMLElement): number[] {
  const path = Array.from(container.querySelectorAll("svg path")).find(
    (element) => element.getAttribute("fill") === "none",
  );
  const d = path?.getAttribute("d") ?? "";
  return Array.from(d.matchAll(/[ML](-?\d+(?:\.\d+)?),/g)).map((match) => Number(match[1]));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Status chart time axis edge cases", () => {
  it("spaces points evenly when every point has the same time", () => {
    const same = localIso(13, 10, 0);
    const { container } = renderChart([same, same, same], [1, 2, 3]);

    expect(lineXs(container)).toEqual([0, 360, 720]);
  });

  it("keeps time-based positions around a null point", () => {
    const { container } = renderChart(
      [localIso(13, 10, 0), localIso(13, 10, 30), localIso(13, 10, 45), localIso(13, 12, 0)],
      [1, null, 3, 4],
    );

    // 45 of 120 minutes is 37.5% of the width.
    expect(lineXs(container)).toEqual([0, 270, 720]);
  });

  it("shows the date in the table rows and the tooltip when the span crosses midnight", () => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 720,
      bottom: 160,
      width: 720,
      height: 160,
      toJSON: () => ({}),
    } as DOMRect);
    const { container } = renderChart([localIso(12, 23, 30), localIso(13, 0, 30)], [1, 2]);

    const table = container.querySelector("table") as HTMLTableElement;
    expect(within(table).getByText("Dec 12, 23:30")).toBeDefined();
    expect(within(table).getByText("Dec 13, 00:30")).toBeDefined();

    fireEvent.mouseMove(container.querySelector("svg") as SVGSVGElement, { clientX: 700 });
    expect(container.textContent).toContain("runs: 2");
    const tooltipTimes = Array.from(container.querySelectorAll("div")).filter(
      (element) => element.children.length === 0 && element.textContent === "Dec 13, 00:30",
    );
    expect(tooltipTimes).toHaveLength(1);
  });
});
