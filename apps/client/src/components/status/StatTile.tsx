import type { ReactNode } from "react";

interface StatTileProps {
  label: string;
  value: string;
  hint?: string;
  children?: ReactNode;
}

/** Hero-number tile: the value is the chart. Text wears text tokens only. */
export function StatTile({ label, value, hint, children }: StatTileProps) {
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-bg-tertiary)] p-4">
      <span className="text-xs text-[var(--color-text-tertiary)]">{label}</span>
      <span className="font-mono text-2xl text-[var(--color-text-primary)]">{value}</span>
      {hint ? <span className="text-xs text-[var(--color-text-secondary)]">{hint}</span> : null}
      {children}
    </div>
  );
}
