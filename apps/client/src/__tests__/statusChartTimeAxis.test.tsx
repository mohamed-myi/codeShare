import { fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TimeSeriesChart } from "../components/status/TimeSeriesChart.tsx";

// Status chart time axis (longrun live-test-fixes, task b07-status-legal): AC-L17b and AC-XB6.
// Timestamps are built from local dates, so the expected labels hold in any time zone.

function localIso(month: number, day: number, hours: number, minutes: number): string {
  return new Date(2026, month, day, hours, minutes).toISOString();
}

/** Leaf elements outside the "View as table" table and outside the SVG. */
function textLeaves(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>("*")).filter(
    (element) =>
      element.children.length === 0 && !element.closest("table") && !element.closest("svg"),
  );
}

function leafTexts(container: HTMLElement): string[] {
  return textLeaves(container).map((element) => (element.textContent ?? "").trim());
}

function renderChart(timestamps: string[], points: number[]) {
  return render(
    <TimeSeriesChart
      title="Completed runs per minute (24h)"
      unit=""
      timestamps={timestamps}
      series={[{ name: "runs", color: "var(--color-info)", points }]}
    />,
  );
}

/** The x coordinates of the series line, in SVG user units, in drawing order. */
function lineXs(container: HTMLElement): number[] {
  const svg = container.querySelector("svg");
  expect(svg, "the chart SVG").not.toBeNull();
  const linePath = Array.from(svg?.querySelectorAll("path") ?? []).find(
    (path) => path.getAttribute("fill") === "none",
  );
  if (linePath) {
    const d = linePath.getAttribute("d") ?? "";
    return Array.from(d.matchAll(/[ML]\s*(-?\d+(?:\.\d+)?)[\s,]+(-?\d+(?:\.\d+)?)/g)).map((match) =>
      Number(match[1]),
    );
  }
  const polyline = svg?.querySelector("polyline");
  const raw = polyline?.getAttribute("points") ?? "";
  return Array.from(raw.matchAll(/(-?\d+(?:\.\d+)?)[\s,]+(-?\d+(?:\.\d+)?)/g)).map((match) =>
    Number(match[1]),
  );
}

/** The vertical hover line's x, in SVG user units, or null when none is drawn. */
function hoverLineX(container: HTMLElement): number | null {
  const vertical = Array.from(container.querySelectorAll("svg line")).find((line) => {
    const x1 = line.getAttribute("x1");
    return (
      x1 !== null &&
      x1 === line.getAttribute("x2") &&
      line.getAttribute("y1") !== line.getAttribute("y2")
    );
  });
  return vertical ? Number(vertical.getAttribute("x1")) : null;
}

describe("Chart time labels (AC-L17b)", () => {
  it("shows the date and the time when the first and last points fall on different days, and the time only on 1 day", () => {
    const acrossMidnight = [
      localIso(11, 12, 21, 5),
      localIso(11, 12, 23, 30),
      localIso(11, 13, 2, 0),
      localIso(11, 13, 21, 4),
    ];
    const view = renderChart(acrossMidnight, [1, 2, 3, 4]);

    let texts = leafTexts(view.container);
    expect(texts).toContain("Dec 12, 21:05");
    expect(texts).toContain("Dec 13, 21:04");

    const oneDay = [
      localIso(11, 13, 9, 5),
      localIso(11, 13, 12, 0),
      localIso(11, 13, 18, 30),
      localIso(11, 13, 21, 4),
    ];
    view.rerender(
      <TimeSeriesChart
        title="Completed runs per minute (24h)"
        unit=""
        timestamps={oneDay}
        series={[{ name: "runs", color: "var(--color-info)", points: [1, 2, 3, 4] }]}
      />,
    );

    texts = leafTexts(view.container);
    expect(texts).toContain("09:05");
    expect(texts).toContain("21:04");
    expect(texts.some((text) => text.includes("Dec"))).toBe(false);
  });

  it("shows the date on both labels when the span crosses midnight by a minute", () => {
    const { container } = renderChart([localIso(11, 12, 23, 59), localIso(11, 13, 0, 0)], [5, 6]);

    const texts = leafTexts(container);
    expect(texts).toContain("Dec 12, 23:59");
    expect(texts).toContain("Dec 13, 00:00");
  });
});

describe("Chart x positions by time (AC-XB6)", () => {
  // Minutes after the first point: a gap with no rows between 2 and 60.
  const offsets = [0, 1, 2, 60];
  const start = new Date(2026, 11, 13, 10, 0).getTime();
  const timestamps = offsets.map((minutes) => new Date(start + minutes * 60_000).toISOString());
  const values = [1, 2, 3, 4];

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("places each point by its time between the first and last point", () => {
    const { container } = renderChart(timestamps, values);

    const xs = lineXs(container);
    expect(xs).toHaveLength(offsets.length);
    const first = xs[0] ?? 0;
    const last = xs[xs.length - 1] ?? 0;
    expect(last).toBeGreaterThan(first);
    offsets.forEach((minutes, i) => {
      const expected = first + ((last - first) * minutes) / 60;
      expect(xs[i], `point ${i} at +${minutes} min`).toBeCloseTo(expected, 0);
    });
  });

  it("moves the hover line and tooltip to the point nearest the pointer in time", () => {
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
    const { container } = renderChart(timestamps, values);
    const svg = container.querySelector("svg");
    expect(svg).not.toBeNull();
    const xs = lineXs(container);

    // 75% across is about 45 minutes in: the last point (+60) is nearest in time.
    fireEvent.mouseMove(svg as SVGSVGElement, { clientX: 540, clientY: 80 });
    expect(container.textContent).toContain("runs: 4");
    expect(hoverLineX(container)).toBeCloseTo(xs[3] ?? Number.NaN, 0);

    // 30% across is about 15 minutes in: the third point (+2) is nearest in time.
    fireEvent.mouseMove(svg as SVGSVGElement, { clientX: 216, clientY: 80 });
    expect(container.textContent).toContain("runs: 3");
    expect(container.textContent).not.toContain("runs: 2");
    expect(hoverLineX(container)).toBeCloseTo(xs[2] ?? Number.NaN, 0);
  });
});
