/// <reference types="node" />

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { palette } from "../../../../e2e/support/themeTokens.ts";
import { THEME_COLORS } from "../lib/theme.ts";

function extractThemeToken(css: string, name: string): string {
  const match = css.match(new RegExp(`${name}:\\s*([^;]+);`));
  if (!match) {
    throw new Error(`Missing theme token: ${name}`);
  }
  return match[1].trim();
}

function parseHexColor(value: string) {
  const normalized = value.replace("#", "");
  if (normalized.length !== 6) {
    throw new Error(`Unsupported hex color: ${value}`);
  }

  return {
    r: Number.parseInt(normalized.slice(0, 2), 16),
    g: Number.parseInt(normalized.slice(2, 4), 16),
    b: Number.parseInt(normalized.slice(4, 6), 16),
  };
}

function parseRgbaColor(value: string) {
  const match = value.match(
    /^rgba\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(0|0?\.\d+|1)\s*\)$/,
  );
  if (!match) {
    throw new Error(`Unsupported rgba color: ${value}`);
  }

  return {
    r: Number(match[1]),
    g: Number(match[2]),
    b: Number(match[3]),
    a: Number(match[4]),
  };
}

function compositeOverBackground(foreground: string, background: string) {
  const fg = parseRgbaColor(foreground);
  const bg = parseHexColor(background);

  return {
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
  };
}

function toRelativeLuminance(channel: number): number {
  const normalized = channel / 255;
  if (normalized <= 0.03928) {
    return normalized / 12.92;
  }
  return ((normalized + 0.055) / 1.055) ** 2.4;
}

function contrastRatio(
  foreground: { r: number; g: number; b: number },
  background: string | ReturnType<typeof parseHexColor>,
): number {
  const bg = typeof background === "string" ? parseHexColor(background) : background;
  const foregroundLuminance =
    0.2126 * toRelativeLuminance(foreground.r) +
    0.7152 * toRelativeLuminance(foreground.g) +
    0.0722 * toRelativeLuminance(foreground.b);
  const backgroundLuminance =
    0.2126 * toRelativeLuminance(bg.r) +
    0.7152 * toRelativeLuminance(bg.g) +
    0.0722 * toRelativeLuminance(bg.b);

  const lighter = Math.max(foregroundLuminance, backgroundLuminance);
  const darker = Math.min(foregroundLuminance, backgroundLuminance);
  return (lighter + 0.05) / (darker + 0.05);
}

const sheet = readFileSync(path.resolve(__dirname, "../index.css"), "utf8");
const blocks = {
  dark: sheet.match(/@theme static\s*\{([^}]+)/)?.[1] ?? "",
  light: sheet.match(/:root\[data-theme="light"\]\s*\{([^}]+)/)?.[1] ?? "",
};

describe.each(["light", "dark"] as const)("%s theme contrast", (theme) => {
  const css = blocks[theme];
  const background = extractThemeToken(css, "--color-bg-primary");

  it("keeps tertiary text at WCAG AA contrast on the primary background", () => {
    const tertiary = extractThemeToken(css, "--color-text-tertiary");
    const blended = compositeOverBackground(tertiary, background);
    expect(contrastRatio(blended, background)).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps secondary text at WCAG AA contrast on the primary background", () => {
    const secondary = extractThemeToken(css, "--color-text-secondary");
    const blended = compositeOverBackground(secondary, background);
    expect(contrastRatio(blended, background)).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps difficulty-easy at WCAG AA contrast on the primary background", () => {
    const easy = extractThemeToken(css, "--color-difficulty-easy");
    const blended = compositeOverBackground(easy, background);
    expect(contrastRatio(blended, background)).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps difficulty-medium at WCAG AA contrast on the primary background", () => {
    const medium = extractThemeToken(css, "--color-difficulty-medium");
    const blended = compositeOverBackground(medium, background);
    expect(contrastRatio(blended, background)).toBeGreaterThanOrEqual(4.5);
  });

  const token = (key: string) => extractThemeToken(css, `--color-${key}`);
  const ratio = (key: string, bg: string) => {
    const color = token(key);
    return contrastRatio(
      color.startsWith("#") ? parseHexColor(color) : compositeOverBackground(color, bg),
      bg,
    );
  };

  it("matches the complete reference palette and meta color", () => {
    expect(css.match(/--color-[\w-]+/g)?.sort()).toEqual(
      Object.keys(palette)
        .map((name) => `--color-${name}`)
        .sort(),
    );
    for (const [name, pair] of Object.entries(palette)) expect(token(name)).toBe(pair[theme]);
    expect(THEME_COLORS[theme]).toBe(background);
  });

  it("distinguishes section borders from inner lines", () => {
    const section = ratio("border-section", background);
    expect(section).toBeGreaterThanOrEqual(1.3);
    for (const line of ["border-subtle", "border-strong"])
      expect(section).toBeGreaterThan(ratio(line, background));
  });

  const statuses = ["success", "warning", "error", "info"];
  it.each([
    "bg-primary",
    "bg-secondary",
    "bg-tertiary",
  ])("keeps text and controls legible on %s", (bg) => {
    const texts = [
      "text-primary",
      "text-secondary",
      "text-tertiary",
      "accent-text",
      ...statuses.map((key) => `${key}-text`),
      "difficulty-easy",
      "difficulty-medium",
      "difficulty-hard",
    ];
    if (bg !== "bg-tertiary") for (let i = 1; i <= 8; i++) texts.push(`presence-${i}`);
    for (const text of texts) expect(ratio(text, token(bg)), text).toBeGreaterThanOrEqual(4.5);
    for (const key of [...statuses, "accent", "focus-ring"])
      expect(ratio(key, token(bg)), key).toBeGreaterThanOrEqual(3);
  });
  it("keeps filled buttons and status text legible", () => {
    expect(ratio("bg-primary", token("accent"))).toBeGreaterThanOrEqual(4.5);
    for (const status of statuses)
      expect(
        contrastRatio(
          parseHexColor(token(`${status}-text`)),
          compositeOverBackground(token(`${status}-subtle`), background),
        ),
      ).toBeGreaterThanOrEqual(4.5);
  });

  it("distinguishes difficulty levels by hue and chroma", () => {
    const hues = ["easy", "medium", "hard"].map((level) => {
      const { r, g, b } = parseRgbaColor(token(`difficulty-${level}`));
      const max = Math.max(r, g, b);
      const chroma = max - Math.min(r, g, b);
      expect(chroma).toBeGreaterThanOrEqual(24);
      const hue =
        max === r ? (g - b) / chroma : max === g ? 2 + (b - r) / chroma : 4 + (r - g) / chroma;
      return (hue * 60 + 360) % 360;
    });
    for (const [index, hue] of hues.entries())
      for (const other of hues.slice(index + 1)) {
        const distance = Math.abs(hue - other);
        expect(Math.min(distance, 360 - distance)).toBeGreaterThanOrEqual(30);
      }
  });
});
