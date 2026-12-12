/// <reference types="node" />

// Acceptance tests for longrun ux-fixes task t09-cursors (AC-F1, R-9, R-11).
//
// Contract for apps/client/src/lib/presenceColor.ts:
// - `PRESENCE_COLORS` is the fixed palette. Each entry is the name of a CSS
//   color token defined in index.css, of the form `--color-presence-<id>`.
// - `presenceColor(name)` picks 1 palette entry from a hash of the name, so the
//   same name always gives the same color.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PRESENCE_COLORS, presenceColor } from "../lib/presenceColor.ts";

const rawCss = readFileSync(path.resolve(__dirname, "../index.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

describe("presence color palette", () => {
  it("is a fixed list of distinct presence color tokens", () => {
    expect(Array.isArray(PRESENCE_COLORS)).toBe(true);
    expect(PRESENCE_COLORS.length).toBeGreaterThanOrEqual(2);
    expect(new Set(PRESENCE_COLORS).size).toBe(PRESENCE_COLORS.length);
    for (const token of PRESENCE_COLORS) {
      expect(token).toMatch(/^--color-presence-[a-z0-9-]+$/);
    }
  });

  it("defines every palette token in index.css with a color value (R-9)", () => {
    for (const token of PRESENCE_COLORS) {
      const declaration = new RegExp(`${escapeRegExp(token)}\\s*:\\s*([^;]+);`);
      const match = rawCss.match(declaration);
      expect(match, `${token} is not defined in index.css`).not.toBeNull();
      const value = match?.[1]?.trim() ?? "";
      expect(value).toMatch(/^(#[0-9a-fA-F]{3,8}|rgba?\(|hsla?\(|oklch\(|oklab\(|var\(--color-)/);
    }
  });
});

describe("presenceColor", () => {
  it("returns a palette color for a name", () => {
    expect(PRESENCE_COLORS).toContain(presenceColor("Alex"));
    expect(PRESENCE_COLORS).toContain(presenceColor("Blair"));
    expect(PRESENCE_COLORS).toContain(presenceColor("x"));
  });

  it("always gives the same color for the same name", () => {
    const names = ["Alex", "Blair", "Casey", "Dana", "Émile", "李雷", "a".repeat(30)];
    for (const name of names) {
      const first = presenceColor(name);
      for (let i = 0; i < 5; i += 1) {
        expect(presenceColor(name)).toBe(first);
      }
    }
  });

  it("spreads different names across the palette", () => {
    const names = Array.from({ length: 40 }, (_, i) => `Person ${i}`);
    const colors = new Set(names.map((name) => presenceColor(name)));
    expect(colors.size).toBeGreaterThanOrEqual(2);
  });

  it("returns a palette color for names that look like markup or CSS (R-11)", () => {
    const hostile = ["<img src=x onerror=alert(1)>", "red;}body{display:none", "</style>"];
    for (const name of hostile) {
      expect(PRESENCE_COLORS).toContain(presenceColor(name));
    }
  });
});
