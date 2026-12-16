import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { fixtures } from "../seeds/data/index.js";
import { roadmapSlugs, withRoadmapOrder } from "../seeds/roadmapOrder.js";

it("assigns every fixture its 1-based position, keeping category order", () => {
  const seeded = fixtures.map(({ problem }) => withRoadmapOrder(problem));
  expect(seeded).toHaveLength(150);
  expect(roadmapSlugs.slice(0, 3)).toEqual(["contains-duplicate", "valid-anagram", "two-sum"]);
  expect(seeded.map((p) => p.category)).toEqual(
    [...seeded].sort((a, b) => a.roadmapOrder - b.roadmapOrder).map((p) => p.category),
  );
  expect(roadmapSlugs).toHaveLength(seeded.length);
  for (const [index, slug] of roadmapSlugs.entries()) {
    expect(seeded.find((p) => p.slug === slug)?.roadmapOrder).toBe(index + 1);
  }
});

it("backfills the same positions for every curated row including deleted ones", () => {
  const sql = readFileSync(new URL("../migrations/009_roadmap_order.sql", import.meta.url), "utf8");
  const values = Array.from(sql.matchAll(/\('([^']+)', (\d+)\)/g), ([, slug, position]) => [
    slug,
    Number(position),
  ]);
  expect(values).toEqual(roadmapSlugs.map((slug, i) => [slug, i + 1]));
  expect(sql).toMatch(/WHERE p.slug = roadmap.slug AND p.source = 'curated';/);
  expect(sql).not.toContain("deleted_at");
});
