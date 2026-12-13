/// <reference types="node" />

// Acceptance tests for longrun live-test-fixes task e05-problems-page: AC-L33 and AC-XE8,
// the CSS text half. The fade-up entry animation must leave no opacity behind, so a
// disabled row's `disabled:opacity-40` (0.4) applies after the animation ends. Rows still
// fade in, and the animation stays under the reduced-motion rule (R-10).
//
// The computed opacity itself is a browser check in e2e/tests/94-problems-page.spec.ts (R-17).

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const INDEX_CSS = readFileSync(path.resolve(__dirname, "../index.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

/** Returns the body of the block that starts at `open` (the index of a "{"). */
function blockBody(css: string, open: number): string {
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === "{") depth += 1;
    else if (css[i] === "}") {
      depth -= 1;
      if (depth === 0) return css.slice(open + 1, i);
    }
  }
  throw new Error("Unbalanced braces in index.css");
}

function keyframes(name: string): Map<string, string> {
  const match = new RegExp(`@keyframes\\s+${name}\\s*\\{`).exec(INDEX_CSS);
  if (!match) throw new Error(`@keyframes ${name} not found`);
  const body = blockBody(INDEX_CSS, match.index + match[0].length - 1);
  const frames = new Map<string, string>();
  const frameRe = /([^{}]+)\{([^{}]*)\}/g;
  for (const m of body.matchAll(frameRe)) {
    for (const selector of (m[1] ?? "").split(",")) {
      const key = selector.trim().toLowerCase();
      const normalized = key === "from" ? "0%" : key === "to" ? "100%" : key;
      frames.set(normalized, `${frames.get(normalized) ?? ""};${m[2] ?? ""}`);
    }
  }
  return frames;
}

/** Declarations of every top-level or nested rule whose selector list holds `.fade-up-in`. */
function fadeUpInDeclarations(): string[] {
  const bodies: string[] = [];
  const re = /([^{};]*\.fade-up-in\b[^{};]*)\{/g;
  for (const m of INDEX_CSS.matchAll(re)) {
    const selector = (m[1] ?? "").trim();
    if (selector.startsWith("@")) continue;
    bodies.push(blockBody(INDEX_CSS, m.index + m[0].length - 1));
  }
  return bodies;
}

function declarationValues(bodies: string[], property: string): string[] {
  const re = new RegExp(`(?:^|[;{\\s])${property}\\s*:\\s*([^;]+)`, "g");
  return bodies.flatMap((body) => [...body.matchAll(re)].map((m) => (m[1] ?? "").trim()));
}

describe("AC-L33: the fade-up animation leaves no opacity behind", () => {
  it("rows still fade in, with the stagger covered, and no final opacity is held", () => {
    const bodies = fadeUpInDeclarations();
    const frames = keyframes("fade-up");

    // Rows still fade in: .fade-up-in runs fade-up, which starts at opacity 0.
    const animations = declarationValues(bodies, "animation(?:-name)?");
    expect(animations.some((value) => /\bfade-up\b/.test(value))).toBe(true);
    expect(frames.get("0%") ?? "").toMatch(/opacity\s*:\s*0(?:\.0+)?\s*(?:;|$)/);

    const shorthand = declarationValues(bodies, "animation").filter((v) => /\bfade-up\b/.test(v));
    const fillModes = declarationValues(bodies, "animation-fill-mode");
    const fills = (re: RegExp) =>
      shorthand.some((v) => re.test(v)) || fillModes.some((v) => re.test(v));

    // The first frame still covers the stagger delay, so rows don't show before they fade in.
    expect(fills(/\b(?:both|backwards)\b/)).toBe(true);

    // No opacity is left behind: the last frame sets none, or the fill mode doesn't keep it.
    const last = frames.get("100%") ?? "";
    const lastSetsOpacity = /(?:^|;)\s*opacity\s*:/.test(last);
    const fillsForwards = fills(/\b(?:both|forwards)\b/);
    expect(
      lastSetsOpacity && fillsForwards,
      `fade-up last frame: "${last.trim()}"; .fade-up-in animation: ${JSON.stringify(
        shorthand,
      )}; fill mode: ${JSON.stringify(fillModes)}`,
    ).toBe(false);
  });
});
