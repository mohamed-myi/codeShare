/// <reference types="node" />
// AC-XB2 (longrun live-test-fixes, task b02-mono-font): monospace text uses the app's
// monospace font. Tailwind 4 compiles `font-[var(--font-family-mono)]` to a font-weight, so
// no source may use the `font-[var(...)]` form (R-18), and `font-mono` must resolve to the
// app's token. The computed font-family check runs in the browser (80-css-foundations.spec.ts).
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC_DIR = path.resolve(__dirname, "..");
const INDEX_CSS = path.join(SRC_DIR, "index.css");
const FONT_VAR_FORM = /font-\[var\(/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sourceFiles(full);
    return /\.(tsx?|css)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

/** The body of the top-level `@theme { ... }` block, without comments. */
function themeBlock(css: string): string {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const start = source.search(/@theme(?:\s+static)?\s*\{/);
  expect(start, "index.css has an @theme block").toBeGreaterThanOrEqual(0);
  const open = source.indexOf("{", start);
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    if (source[index] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, index);
    }
  }
  throw new Error("unterminated @theme block");
}

function declaration(block: string, name: string): string | undefined {
  const match = new RegExp(`(?:^|[;{\\s])${name}\\s*:\\s*([^;]+);`).exec(block);
  return match?.[1]?.trim().replace(/\s+/g, " ");
}

describe("AC-XB2: monospace text uses the app's monospace font", () => {
  it("finds source files to check", () => {
    expect(sourceFiles(SRC_DIR).length).toBeGreaterThan(10);
  });

  it("matches the font-[var(...)] form it looks for, and only that", () => {
    for (const sample of [
      'className="font-[var(--font-family-mono)] text-xs"',
      'className="md:font-[var(--font-family-primary)]"',
      '"px-0.5 font-[var(--font-family-mono)]"',
    ]) {
      expect(FONT_VAR_FORM.test(sample), sample).toBe(true);
    }
    for (const sample of [
      'className="font-mono text-xs"',
      'className="font-medium"',
      'className="text-[var(--color-text-primary)]"',
    ]) {
      expect(FONT_VAR_FORM.test(sample), sample).toBe(false);
    }
  });

  it("finds no class in the font-[var(...)] form in any client source", () => {
    const offenders = sourceFiles(SRC_DIR).flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .map((line, index) => ({ line, index }))
        .filter(({ line }) => FONT_VAR_FORM.test(line))
        .map(({ index }) => `${path.relative(SRC_DIR, file)}:${index + 1}`),
    );

    expect(offenders).toEqual([]);
  });

  it("keeps the --font-family-mono token unchanged in @theme", () => {
    const theme = themeBlock(readFileSync(INDEX_CSS, "utf8"));
    expect(declaration(theme, "--font-family-mono")).toBe(
      '"JetBrains Mono", ui-monospace, monospace',
    );
  });

  it("points Tailwind's --font-mono at the app's monospace token in @theme", () => {
    const theme = themeBlock(readFileSync(INDEX_CSS, "utf8"));
    expect(declaration(theme, "--font-mono")).toBe("var(--font-family-mono)");
  });
});
