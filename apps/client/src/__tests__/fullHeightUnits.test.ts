/// <reference types="node" />

// Acceptance tests for longrun ux-fixes task t27-titles-labels, finishing AC-F84:
// full-height layouts use dvh units in place of 100vh. index.css redefines h-screen and
// min-h-screen with dvh (checked in baseStyles.test.ts), but an arbitrary value such as
// min-h-[calc(100vh-4rem)] in a component bypasses that, so the client source must not
// use 100vh at all. Client tests run without CSS, so this reads the source text.

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const CLIENT_SRC = path.resolve(__dirname, "..");

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === "__tests__") continue;
      out.push(...listSourceFiles(full));
    } else if (/\.(ts|tsx|css)$/.test(entry) && !/\.test\.(ts|tsx)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

function filesMatching(pattern: RegExp): string[] {
  return listSourceFiles(CLIENT_SRC)
    .filter((file) => pattern.test(readFileSync(file, "utf8")))
    .map((file) => path.relative(CLIENT_SRC, file));
}

describe("AC-F84: dvh in place of 100vh", () => {
  it("does not use 100vh anywhere in the client source", () => {
    expect(filesMatching(/100vh/)).toEqual([]);
  });

  it("uses dvh in the Access gate and Home full-height layouts", () => {
    for (const file of ["components/AccessGate.tsx", "pages/HomePage.tsx"]) {
      const source = readFileSync(path.join(CLIENT_SRC, file), "utf8");
      expect(source, file).not.toMatch(/\d+vh\b/);
      expect(source, file).toMatch(/min-h-screen|min-h-\[[^\]]*dvh[^\]]*\]|dvh/);
    }
  });
});
