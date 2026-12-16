import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { fixtures } from "../seeds/data/index.js";

// AC-XE7 and R-23: the seed fix for subscripts (AC-L46a) also ships as a data
// migration, because deploys run only the migrations and the seed skips
// existing slugs. This test reads the migration file and compares the values
// it sets with the seed fixtures.

const MIGRATION_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "migrations",
  "008_fix_problem_subscripts.sql",
);

// Every seeded problem whose description or constraints wrote a subscript as a
// bare form (for example `ai`, `starti`, `x1`, `s1 + t1`) before this fix.
const SLUGS_WITH_BARE_SUBSCRIPTS = [
  "cheapest-flights-within-k-stops",
  "course-schedule",
  "course-schedule-ii",
  "graph-valid-tree",
  "insert-interval",
  "interleaving-string",
  "k-closest-points-to-origin",
  "meeting-rooms",
  "meeting-rooms-ii",
  "merge-intervals",
  "merge-triplets-to-form-target-triplet",
  "min-cost-to-connect-all-points",
  "minimum-interval-to-include-each-query",
  "network-delay-time",
  "non-overlapping-intervals",
  "number-of-connected-components-in-an-undirected-graph",
  "pacific-atlantic-water-flow",
  "reconstruct-itinerary",
  "redundant-connection",
  "two-sum-ii-input-array-is-sorted",
  "word-ladder",
];

type Token =
  | { kind: "string"; value: string }
  | { kind: "word"; value: string }
  | { kind: "punct"; value: string };

function tokenize(sql: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < sql.length) {
    const char = sql[i];
    if (/\s/.test(char)) {
      i += 1;
      continue;
    }
    if (sql.startsWith("--", i)) {
      const end = sql.indexOf("\n", i);
      i = end === -1 ? sql.length : end + 1;
      continue;
    }
    if (sql.startsWith("/*", i)) {
      const end = sql.indexOf("*/", i + 2);
      if (end === -1) throw new Error("unterminated block comment");
      i = end + 2;
      continue;
    }
    if (char === "$") {
      const tagMatch = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (tagMatch) {
        const tag = tagMatch[0];
        const start = i + tag.length;
        const end = sql.indexOf(tag, start);
        if (end === -1) throw new Error(`unterminated dollar quote ${tag}`);
        tokens.push({ kind: "string", value: sql.slice(start, end) });
        i = end + tag.length;
        continue;
      }
    }
    if (char === "'" || ((char === "E" || char === "e") && sql[i + 1] === "'")) {
      const escapeForm = char !== "'";
      let j = escapeForm ? i + 2 : i + 1;
      let value = "";
      for (;;) {
        if (j >= sql.length) throw new Error("unterminated string literal");
        const c = sql[j];
        if (c === "'" && sql[j + 1] === "'") {
          value += "'";
          j += 2;
        } else if (c === "'") {
          j += 1;
          break;
        } else if (escapeForm && c === "\\") {
          const next = sql[j + 1];
          value += next === "n" ? "\n" : next === "t" ? "\t" : next;
          j += 2;
        } else {
          value += c;
          j += 1;
        }
      }
      tokens.push({ kind: "string", value });
      i = j;
      continue;
    }
    const wordMatch = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(sql.slice(i));
    if (wordMatch) {
      tokens.push({ kind: "word", value: wordMatch[0] });
      i += wordMatch[0].length;
      continue;
    }
    if (sql.startsWith("::", i)) {
      tokens.push({ kind: "punct", value: "::" });
      i += 2;
      continue;
    }
    tokens.push({ kind: "punct", value: char });
    i += 1;
  }
  return tokens;
}

function splitStatements(tokens: Token[]): Token[][] {
  const statements: Token[][] = [];
  let current: Token[] = [];
  for (const token of tokens) {
    if (token.kind === "punct" && token.value === ";") {
      if (current.length > 0) statements.push(current);
      current = [];
    } else {
      current.push(token);
    }
  }
  if (current.length > 0) statements.push(current);
  return statements;
}

function isWord(token: Token | undefined, value: string): boolean {
  return token?.kind === "word" && token.value.toLowerCase() === value.toLowerCase();
}

function isPunct(token: Token | undefined, value: string): boolean {
  return token?.kind === "punct" && token.value === value;
}

function lastSegment(name: string): string {
  const parts = name.toLowerCase().split(".");
  return parts[parts.length - 1];
}

interface ParsedUpdate {
  table: string;
  description: string | undefined;
  constraints: string[] | undefined;
  whereSlug: string | undefined;
  whereSource: string | undefined;
}

function skipCast(tokens: Token[], index: number): number {
  let i = index;
  if (isPunct(tokens[i], "::")) {
    i += 1;
    if (tokens[i]?.kind === "word") i += 1;
    while (isPunct(tokens[i], "[") && isPunct(tokens[i + 1], "]")) {
      i += 2;
    }
  }
  return i;
}

function parseStringArray(tokens: Token[], index: number): { values: string[]; next: number } {
  if (!isWord(tokens[index], "ARRAY") || !isPunct(tokens[index + 1], "[")) {
    throw new Error("constraints must be set with ARRAY[...] of string literals");
  }
  const values: string[] = [];
  let i = index + 2;
  while (!isPunct(tokens[i], "]")) {
    const token = tokens[i];
    if (!token) throw new Error("unterminated ARRAY");
    if (token.kind !== "string") {
      throw new Error(`unexpected token in constraints ARRAY: ${token.value}`);
    }
    values.push(token.value);
    i = skipCast(tokens, i + 1);
    if (isPunct(tokens[i], ",")) i += 1;
  }
  return { values, next: skipCast(tokens, i + 1) };
}

function parseUpdate(statement: Token[]): ParsedUpdate {
  if (!isWord(statement[0], "UPDATE")) {
    throw new Error(`expected only UPDATE statements, got ${statement[0]?.value}`);
  }
  const table = lastSegment(statement[1]?.value ?? "");
  if (!isWord(statement[2], "SET")) {
    throw new Error("expected SET after the table name");
  }

  const result: ParsedUpdate = {
    table,
    description: undefined,
    constraints: undefined,
    whereSlug: undefined,
    whereSource: undefined,
  };

  let i = 3;
  while (i < statement.length && !isWord(statement[i], "WHERE")) {
    const column = statement[i];
    if (column.kind !== "word" || !isPunct(statement[i + 1], "=")) {
      throw new Error(`unexpected token in SET: ${column.value}`);
    }
    const name = lastSegment(column.value);
    i += 2;
    if (name === "constraints") {
      const parsed = parseStringArray(statement, i);
      result.constraints = parsed.values;
      i = parsed.next;
    } else if (statement[i]?.kind === "string") {
      if (name === "description") result.description = statement[i].value;
      i = skipCast(statement, i + 1);
    } else {
      // Other columns (for example updated_at = now()) are allowed; skip the expression.
      while (
        i < statement.length &&
        !isPunct(statement[i], ",") &&
        !isWord(statement[i], "WHERE")
      ) {
        i += 1;
      }
    }
    if (isPunct(statement[i], ",")) i += 1;
  }

  for (let j = i; j < statement.length; j += 1) {
    const token = statement[j];
    if (token.kind !== "word" || !isPunct(statement[j + 1], "=")) continue;
    const value = statement[j + 2];
    if (value?.kind !== "string") continue;
    const name = lastSegment(token.value);
    if (name === "slug") result.whereSlug = value.value;
    if (name === "source") result.whereSource = value.value;
  }

  return result;
}

function readMigrationUpdates(): ParsedUpdate[] {
  const sql = readFileSync(MIGRATION_PATH, "utf8");
  return splitStatements(tokenize(sql)).map(parseUpdate);
}

describe("008_fix_problem_subscripts.sql (AC-XE7, R-23)", () => {
  it("exists as the next migration", () => {
    expect(existsSync(MIGRATION_PATH)).toBe(true);
  });

  it("contains only UPDATEs of problems that set description and constraints for a curated slug", () => {
    const updates = readMigrationUpdates();

    expect(updates.length).toBeGreaterThan(0);
    for (const update of updates) {
      expect(update.table).toBe("problems");
      expect(update.whereSlug).toEqual(expect.any(String));
      expect(update.whereSource, `slug ${update.whereSlug}`).toBe("curated");
      expect(update.description, `slug ${update.whereSlug}`).toEqual(expect.any(String));
      expect(update.constraints, `slug ${update.whereSlug}`).toEqual(expect.any(Array));
    }
  });

  it("updates each slug once, and only slugs that a seed fixture has", () => {
    const slugs = readMigrationUpdates().map((update) => update.whereSlug);
    const fixtureSlugs = new Set(fixtures.map((fixture) => fixture.problem.slug));

    expect(new Set(slugs).size).toBe(slugs.length);
    for (const slug of slugs) {
      expect(fixtureSlugs.has(slug ?? ""), `unknown slug ${slug}`).toBe(true);
    }
  });

  it("sets exactly the fixture's description and constraints for every slug it updates", () => {
    const updates = readMigrationUpdates();

    expect(updates.length).toBeGreaterThan(0);
    for (const update of updates) {
      const fixture = fixtures.find((item) => item.problem.slug === update.whereSlug);
      expect(fixture, `fixture for ${update.whereSlug}`).toBeDefined();
      expect(update.description, `description of ${update.whereSlug}`).toBe(
        fixture?.problem.description,
      );
      expect(update.constraints, `constraints of ${update.whereSlug}`).toEqual(
        fixture?.problem.constraints,
      );
    }
  });

  it("updates every problem whose subscripts the seed fix rewrote", () => {
    const slugs = new Set(readMigrationUpdates().map((update) => update.whereSlug));

    const missing = SLUGS_WITH_BARE_SUBSCRIPTS.filter((slug) => !slugs.has(slug));
    expect(missing).toEqual([]);
  });
});
