import type { ProblemListItem } from "@codeshare/shared";
import { describe, expect, it } from "vitest";
import { IMPORTED_GROUP, orderByRoadmap, sortCategories } from "../roadmapOrder.ts";

function p(id: string, category: string): ProblemListItem {
  return { id, slug: id, title: id, category, difficulty: "easy" };
}

describe("orderByRoadmap", () => {
  it("returns an empty list for no problems", () => {
    expect(orderByRoadmap([])).toEqual([]);
  });

  it("numbers only roadmap problems and keeps incoming order inside a category", () => {
    const result = orderByRoadmap([
      p("x", "Algorithms"),
      p("stack-b", "Stack"),
      p("arr", "Arrays & Hashing"),
      p("stack-a", "Stack"),
      p("y", "Imported"),
    ]);

    expect(result.map((e) => [e.problem.id, e.number, e.group])).toEqual([
      ["arr", 1, "Arrays & Hashing"],
      ["stack-b", 2, "Stack"],
      ["stack-a", 3, "Stack"],
      ["x", null, IMPORTED_GROUP],
      ["y", null, IMPORTED_GROUP],
    ]);
  });

  it("does not mutate its input", () => {
    const input = [p("b", "Stack"), p("a", "Arrays & Hashing")];
    orderByRoadmap(input);
    expect(input.map((x) => x.id)).toEqual(["b", "a"]);
  });
});

describe("sortCategories", () => {
  it("puts roadmap categories first in roadmap order, others after by name", () => {
    expect(sortCategories(["Zeta", "Stack", "Algorithms", "Arrays & Hashing"])).toEqual([
      "Arrays & Hashing",
      "Stack",
      "Algorithms",
      "Zeta",
    ]);
  });
});
