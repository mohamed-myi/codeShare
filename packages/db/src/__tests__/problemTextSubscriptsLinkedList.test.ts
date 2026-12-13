import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { fixtures } from "../seeds/data/index.js";

// Review finding r1 for e06-problem-text: Reorder List wrote its node sequence
// with bare subscripts (L0, L1, Ln). The locked lists in
// problemTextSubscripts.test.ts and problemSubscriptsMigration.test.ts can't be
// edited, so this file covers the L_i forms and the reorder-list migration.

const MIGRATION_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "migrations",
  "008_fix_problem_subscripts.sql",
);

const BARE_NODE_SUBSCRIPTS = ["L0", "L1", "L2", "Ln"] as const;

function reorderList() {
  const fixture = fixtures.find((item) => item.problem.slug === "reorder-list");
  if (!fixture) throw new Error("missing fixture reorder-list");
  return fixture;
}

describe("linked list problem text subscripts (AC-L46a, AC-XE7)", () => {
  it("no seeded problem writes a list node as a bare L0, L1, L2 or Ln", () => {
    const offenders: string[] = [];
    for (const fixture of fixtures) {
      const parameterNames = new Set(fixture.boilerplate.parameterNames);
      for (const text of [fixture.problem.description, ...fixture.problem.constraints]) {
        for (const form of BARE_NODE_SUBSCRIPTS) {
          if (parameterNames.has(form)) continue;
          if (new RegExp(`\\b${form}\\b`).test(text)) {
            offenders.push(`${fixture.problem.slug}: ${form}`);
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("writes the Reorder List sequences with underscores", () => {
    const { description } = reorderList().problem;
    expect(description).toContain("`L_0 -> L_1 -> ... -> L_(n-1) -> L_n`");
    expect(description).toContain("`L_0 -> L_n -> L_1 -> L_(n-1) -> L_2 -> L_(n-2) -> ...`");
  });

  it("migration 008 sets the curated Reorder List text to the fixture text", () => {
    const sql = readFileSync(MIGRATION_PATH, "utf8");
    const statement = sql
      .split(/;\s*\n/)
      .find((part) => part.includes("WHERE slug = 'reorder-list' AND source = 'curated'"));
    expect(statement).toBeDefined();

    const { description, constraints } = reorderList().problem;
    expect(statement).toContain(`description = $txt$${description}$txt$`);
    const arrayBody = constraints.map((item) => `    $txt$${item}$txt$`).join(",\n");
    expect(statement).toContain(`constraints = ARRAY[\n${arrayBody}\n  ]::text[]`);
  });
});
