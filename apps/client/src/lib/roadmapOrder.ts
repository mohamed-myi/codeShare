import type { ProblemListItem } from "@codeshare/shared";

/** NeetCode roadmap category order. The single source of the problem list order. */
export const ROADMAP_CATEGORY_ORDER: readonly string[] = [
  "Arrays & Hashing",
  "Two Pointers",
  "Sliding Window",
  "Stack",
  "Binary Search",
  "Linked List",
  "Trees",
  "Tries",
  "Heap / Priority Queue",
  "Backtracking",
  "Graphs",
  "Advanced Graphs",
  "1-D Dynamic Programming",
  "2-D Dynamic Programming",
  "Greedy",
  "Intervals",
  "Math & Geometry",
  "Bit Manipulation",
];

/** Group heading for problems whose category is not on the roadmap. */
export const IMPORTED_GROUP = "Imported";

export interface RoadmapEntry {
  problem: ProblemListItem;
  /** 1-based place in the roadmap order, or null for imported problems. */
  number: number | null;
  /** The heading the problem is listed under. */
  group: string;
}

function rank(category: string): number {
  const index = ROADMAP_CATEGORY_ORDER.indexOf(category);
  return index === -1 ? ROADMAP_CATEGORY_ORDER.length : index;
}

/**
 * Sorts problems into roadmap order and gives each a fixed number.
 * Problems keep their incoming order within a category. Problems outside the
 * roadmap come last, under the Imported group, with no number.
 */
export function orderByRoadmap(problems: readonly ProblemListItem[]): RoadmapEntry[] {
  const sorted = problems
    .map((problem, index) => ({ problem, index, rank: rank(problem.category) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index);

  let next = 1;
  return sorted.map(({ problem, rank: r }) => {
    const onRoadmap = r < ROADMAP_CATEGORY_ORDER.length;
    return {
      problem,
      number: onRoadmap ? next++ : null,
      group: onRoadmap ? problem.category : IMPORTED_GROUP,
    };
  });
}

/** Sorts category names by roadmap order, with other categories last by name. */
export function sortCategories(categories: readonly string[]): string[] {
  return [...categories].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}
