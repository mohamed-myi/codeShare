import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { TimeSeriesChart } from "../components/status/TimeSeriesChart.tsx";

const twoTimestamps = ["2026-07-17T11:58:00.000Z", "2026-07-17T11:59:00.000Z"];

describe("TimeSeriesChart edge cases", () => {
  it("shows the empty message when there is no history at all", () => {
    render(
      <TimeSeriesChart
        title="Latency"
        unit="ms"
        timestamps={[]}
        series={[{ name: "p50", color: "#3987e5", points: [] }]}
        emptyMessage="Nothing yet"
      />,
    );

    expect(screen.getByText("Nothing yet")).toBeDefined();
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("falls back to the empty state for a single data point", () => {
    render(
      <TimeSeriesChart
        title="Latency"
        unit="ms"
        timestamps={["2026-07-17T11:58:00.000Z"]}
        series={[{ name: "p50", color: "#3987e5", points: [800] }]}
      />,
    );

    expect(screen.getByText(/No data yet/)).toBeDefined();
  });

  it("falls back to the empty state when every point is null", () => {
    render(
      <TimeSeriesChart
        title="Latency"
        unit="ms"
        timestamps={twoTimestamps}
        series={[{ name: "p50", color: "#3987e5", points: [null, null] }]}
      />,
    );

    expect(screen.getByText(/No data yet/)).toBeDefined();
  });

  it("renders an SVG chart and table rows for valid multi-series data", () => {
    render(
      <TimeSeriesChart
        title="Latency"
        unit="ms"
        timestamps={twoTimestamps}
        series={[
          { name: "p50", color: "#3987e5", points: [800, 900] },
          { name: "p95", color: "#d55181", points: [2000, null] },
        ]}
      />,
    );

    expect(screen.getByRole("img", { name: "Latency" })).toBeDefined();
    expect(screen.getByText("View as table")).toBeDefined();
    // Null cells render as the placeholder in the table view.
    expect(screen.getAllByText("--").length).toBeGreaterThan(0);
  });
});
