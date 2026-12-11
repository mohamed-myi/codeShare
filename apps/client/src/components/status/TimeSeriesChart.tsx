import { useCallback, useRef, useState } from "react";

export interface ChartSeries {
  name: string;
  color: string;
  points: Array<number | null>;
}

interface TimeSeriesChartProps {
  title: string;
  unit: string;
  timestamps: string[];
  series: ChartSeries[];
  area?: boolean;
  emptyMessage?: string;
}

const VIEW_W = 720;
const VIEW_H = 200;
const PAD_Y = 8;

function formatTime(iso: string): string {
  const date = new Date(iso);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function formatValue(value: number | null, unit: string): string {
  if (value === null) {
    return "--";
  }
  const rounded = value >= 100 ? Math.round(value) : Math.round(value * 10) / 10;
  return unit ? `${rounded}${unit}` : String(rounded);
}

function niceMax(values: number[]): number {
  const max = Math.max(...values, 1);
  const magnitude = 10 ** Math.floor(Math.log10(max));
  const normalized = max / magnitude;
  const step = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
  return step * magnitude;
}

function buildPath(
  points: Array<number | null>,
  xFor: (i: number) => number,
  yFor: (v: number) => number,
): string {
  let path = "";
  let pendingMove = true;
  points.forEach((value, i) => {
    if (value === null) {
      pendingMove = true;
      return;
    }
    path += `${pendingMove ? "M" : "L"}${xFor(i).toFixed(2)},${yFor(value).toFixed(2)}`;
    pendingMove = false;
  });
  return path;
}

/**
 * Inline SVG time-series chart: 2px lines, recessive grid, crosshair hover
 * tooltip, legend for multi-series, and a table alternative for screen
 * readers and CVD/print cases. One y-axis, always.
 */
export function TimeSeriesChart({
  title,
  unit,
  timestamps,
  series,
  area = false,
  emptyMessage = "No data yet -- check back soon.",
}: TimeSeriesChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  const pointCount = timestamps.length;
  const allValues = series.flatMap((s) => s.points.filter((v): v is number => v !== null));
  const hasData = pointCount >= 2 && allValues.length > 0;
  const yMax = niceMax(allValues);

  const xFor = useCallback(
    (i: number) => (pointCount <= 1 ? 0 : (i / (pointCount - 1)) * VIEW_W),
    [pointCount],
  );
  const yFor = useCallback(
    (value: number) => VIEW_H - PAD_Y - (value / yMax) * (VIEW_H - PAD_Y * 2),
    [yMax],
  );

  const handleMouseMove = useCallback(
    (event: React.MouseEvent<SVGSVGElement>) => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect || pointCount < 2) {
        return;
      }
      const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
      setHoverIndex(Math.round(ratio * (pointCount - 1)));
    },
    [pointCount],
  );

  const gridValues = [yMax, (yMax * 2) / 3, yMax / 3];
  const hoverLeftPct =
    hoverIndex !== null && pointCount > 1 ? (hoverIndex / (pointCount - 1)) * 100 : 0;

  return (
    <figure className="flex flex-col gap-2 rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-bg-tertiary)] p-4">
      <figcaption className="flex items-center justify-between">
        <span className="text-sm text-[var(--color-text-primary)]">{title}</span>
        {series.length >= 2 ? (
          <span className="flex items-center gap-3">
            {series.map((s) => (
              <span
                key={s.name}
                className="flex items-center gap-1.5 text-xs text-[var(--color-text-secondary)]"
              >
                <span
                  aria-hidden="true"
                  className="inline-block h-2 w-2 rounded-full"
                  style={{ backgroundColor: s.color }}
                />
                {s.name}
              </span>
            ))}
          </span>
        ) : null}
      </figcaption>

      {hasData ? (
        <div ref={containerRef} className="relative">
          <svg
            viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
            preserveAspectRatio="none"
            className="h-40 w-full"
            role="img"
            aria-label={title}
            onMouseMove={handleMouseMove}
            onMouseLeave={() => setHoverIndex(null)}
          >
            {gridValues.map((value) => (
              <line
                key={value}
                x1={0}
                x2={VIEW_W}
                y1={yFor(value)}
                y2={yFor(value)}
                stroke="var(--color-border-subtle)"
                strokeWidth={1}
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {area && series[0] ? (
              <path
                d={`${buildPath(series[0].points, xFor, yFor)}L${VIEW_W},${VIEW_H - PAD_Y}L0,${VIEW_H - PAD_Y}Z`}
                fill={series[0].color}
                opacity={0.14}
              />
            ) : null}
            {series.map((s) => (
              <path
                key={s.name}
                d={buildPath(s.points, xFor, yFor)}
                fill="none"
                stroke={s.color}
                strokeWidth={2}
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {hoverIndex !== null ? (
              <line
                x1={xFor(hoverIndex)}
                x2={xFor(hoverIndex)}
                y1={0}
                y2={VIEW_H}
                stroke="var(--color-border-strong)"
                strokeWidth={1}
                vectorEffect="non-scaling-stroke"
              />
            ) : null}
          </svg>

          <div className="pointer-events-none absolute inset-y-0 left-0 flex flex-col justify-between py-1 text-[10px] text-[var(--color-text-tertiary)]">
            <span>{formatValue(yMax, unit)}</span>
            <span>0</span>
          </div>

          {hoverIndex !== null && timestamps[hoverIndex] ? (
            <div
              className="pointer-events-none absolute top-1 z-10 -translate-x-1/2 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-secondary)] px-2.5 py-1.5 text-xs shadow-lg"
              style={{
                left: `clamp(3.5rem, ${hoverLeftPct}%, calc(100% - 3.5rem))`,
              }}
            >
              <div className="text-[var(--color-text-tertiary)]">
                {formatTime(timestamps[hoverIndex])}
              </div>
              {series.map((s) => (
                <div
                  key={s.name}
                  className="flex items-center gap-1.5 text-[var(--color-text-primary)]"
                >
                  <span
                    aria-hidden="true"
                    className="inline-block h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: s.color }}
                  />
                  {s.name}: {formatValue(s.points[hoverIndex] ?? null, unit)}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : (
        <div className="flex h-40 items-center justify-center text-xs text-[var(--color-text-tertiary)]">
          {emptyMessage}
        </div>
      )}

      <div className="flex items-center justify-between text-[10px] text-[var(--color-text-tertiary)]">
        <span>{timestamps[0] ? formatTime(timestamps[0]) : ""}</span>
        <span>{timestamps.at(-1) ? formatTime(timestamps.at(-1) as string) : ""}</span>
      </div>

      <details className="text-xs text-[var(--color-text-secondary)]">
        <summary className="cursor-pointer select-none">View as table</summary>
        <div className="mt-2 max-h-48 overflow-auto">
          <table className="w-full text-left">
            <thead>
              <tr>
                <th className="pr-3 font-normal text-[var(--color-text-tertiary)]">Time</th>
                {series.map((s) => (
                  <th key={s.name} className="pr-3 font-normal text-[var(--color-text-tertiary)]">
                    {s.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {timestamps.map((ts, i) => (
                <tr key={ts}>
                  <td className="pr-3 font-mono">{formatTime(ts)}</td>
                  {series.map((s) => (
                    <td key={s.name} className="pr-3 font-mono">
                      {formatValue(s.points[i] ?? null, unit)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}
