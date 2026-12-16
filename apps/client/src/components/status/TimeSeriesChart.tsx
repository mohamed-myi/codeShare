import { useCallback, useMemo, useRef, useState } from "react";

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

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function formatTime(iso: string, withDate = false): string {
  const date = new Date(iso);
  const time = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  return withDate ? `${MONTHS[date.getMonth()]} ${date.getDate()}, ${time}` : time;
}

/** True when 2 timestamps fall on different days in local time. */
function onDifferentDays(firstIso: string | undefined, lastIso: string | undefined): boolean {
  if (!firstIso || !lastIso) {
    return false;
  }
  const first = new Date(firstIso);
  const last = new Date(lastIso);
  return (
    first.getFullYear() !== last.getFullYear() ||
    first.getMonth() !== last.getMonth() ||
    first.getDate() !== last.getDate()
  );
}

/**
 * Each point's position between the first and last point (0 to 1), from its
 * time (AC-XB6). Falls back to even spacing when the times can't span a range.
 */
function timeRatios(timestamps: string[]): number[] {
  const count = timestamps.length;
  if (count <= 1) {
    return timestamps.map(() => 0);
  }
  const times = timestamps.map((iso) => Date.parse(iso));
  const first = times[0] ?? Number.NaN;
  const last = times[count - 1] ?? Number.NaN;
  const span = last - first;
  if (!Number.isFinite(span) || span <= 0 || times.some((time) => !Number.isFinite(time))) {
    return timestamps.map((_, i) => i / (count - 1));
  }
  return times.map((time) => Math.min(1, Math.max(0, (time - first) / span)));
}

/** The index of the ratio nearest the given one. */
function nearestIndex(ratios: number[], target: number): number {
  let best = 0;
  ratios.forEach((ratio, i) => {
    if (Math.abs(ratio - target) < Math.abs((ratios[best] ?? 0) - target)) {
      best = i;
    }
  });
  return best;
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
  emptyMessage = "No data yet. Check back soon.",
}: TimeSeriesChartProps) {
  const plotRef = useRef<HTMLDivElement>(null);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  const pointCount = timestamps.length;
  const allValues = series.flatMap((s) => s.points.filter((v): v is number => v !== null));
  const hasData = pointCount >= 2 && allValues.length > 0;
  const yMax = niceMax(allValues);

  const ratios = useMemo(() => timeRatios(timestamps), [timestamps]);
  const showDates = onDifferentDays(timestamps[0], timestamps.at(-1));

  const xFor = useCallback((i: number) => (ratios[i] ?? 0) * VIEW_W, [ratios]);
  const yFor = useCallback(
    (value: number) => VIEW_H - PAD_Y - (value / yMax) * (VIEW_H - PAD_Y * 2),
    [yMax],
  );

  const handleMouseMove = useCallback(
    (event: React.MouseEvent<SVGSVGElement>) => {
      const rect = plotRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0 || pointCount < 2) {
        return;
      }
      const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
      setHoverIndex(nearestIndex(ratios, ratio));
    },
    [pointCount, ratios],
  );

  const gridValues = [yMax, (yMax * 2) / 3, yMax / 3];
  const hoverLeftPct = hoverIndex !== null ? (ratios[hoverIndex] ?? 0) * 100 : 0;

  const timeLabels = (
    <div className="col-start-2 flex items-center justify-between text-xs text-[var(--color-text-tertiary)]">
      <span>{timestamps[0] ? formatTime(timestamps[0], showDates) : ""}</span>
      <span>{timestamps.at(-1) ? formatTime(timestamps.at(-1) as string, showDates) : ""}</span>
    </div>
  );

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
        // The value labels sit in a gutter left of the plot, so no gridline or
        // baseline runs through them (AC-L17a).
        <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-2">
          <div className="flex h-40 shrink-0 flex-col justify-between text-right text-xs text-[var(--color-text-tertiary)]">
            <span>{formatValue(yMax, unit)}</span>
            <span>0</span>
          </div>
          <div ref={plotRef} className="relative min-w-0">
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

            {hoverIndex !== null && timestamps[hoverIndex] ? (
              <div
                className="pointer-events-none absolute top-1 z-10 -translate-x-1/2 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-bg-secondary)] px-2.5 py-1.5 text-xs shadow-lg"
                style={{
                  left: `clamp(3.5rem, ${hoverLeftPct}%, calc(100% - 3.5rem))`,
                }}
              >
                <div className="text-[var(--color-text-tertiary)]">
                  {formatTime(timestamps[hoverIndex], showDates)}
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
          {timeLabels}
        </div>
      ) : (
        <>
          <div className="flex h-40 items-center justify-center text-xs text-[var(--color-text-tertiary)]">
            {emptyMessage}
          </div>
          {timeLabels}
        </>
      )}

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
                  <td className="pr-3 font-mono">{formatTime(ts, showDates)}</td>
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
