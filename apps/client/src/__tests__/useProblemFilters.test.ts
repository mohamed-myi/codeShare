import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import {
  isDifficultyFilter,
  PROBLEM_FILTERS_KEY_PREFIX,
  useProblemFilters,
} from "../hooks/useProblemFilters.ts";

beforeEach(() => {
  window.sessionStorage.clear();
});

describe("useProblemFilters", () => {
  it("starts empty when nothing is stored", () => {
    const { result } = renderHook(() => useProblemFilters("room-a"));
    expect(result.current.filters).toEqual({ query: "", category: "", difficulty: "" });
  });

  it("writes each change under the room's key", () => {
    const { result } = renderHook(() => useProblemFilters("room-a"));
    act(() => result.current.setQuery("tree"));
    act(() => result.current.setCategory("Trees"));
    act(() => result.current.setDifficulty("hard"));
    expect(
      JSON.parse(window.sessionStorage.getItem(`${PROBLEM_FILTERS_KEY_PREFIX}room-a`) ?? ""),
    ).toEqual({
      query: "tree",
      category: "Trees",
      difficulty: "hard",
    });
  });

  it("clear empties all 3 values and the stored copy", () => {
    const { result } = renderHook(() => useProblemFilters("room-a"));
    act(() => result.current.setQuery("tree"));
    act(() => result.current.setDifficulty("easy"));
    act(() => result.current.clear());
    expect(result.current.filters).toEqual({ query: "", category: "", difficulty: "" });
    expect(
      JSON.parse(window.sessionStorage.getItem(`${PROBLEM_FILTERS_KEY_PREFIX}room-a`) ?? ""),
    ).toEqual({
      query: "",
      category: "",
      difficulty: "",
    });
  });

  it("reads the other room's filters when the room code changes without a remount", () => {
    window.sessionStorage.setItem(
      `${PROBLEM_FILTERS_KEY_PREFIX}room-b`,
      JSON.stringify({ query: "heap", category: "", difficulty: "medium" }),
    );
    const { result, rerender } = renderHook(({ code }) => useProblemFilters(code), {
      initialProps: { code: "room-a" },
    });
    act(() => result.current.setQuery("tree"));

    rerender({ code: "room-b" });
    expect(result.current.filters).toEqual({ query: "heap", category: "", difficulty: "medium" });

    // Room A kept its own value.
    rerender({ code: "room-a" });
    expect(result.current.filters.query).toBe("tree");
  });

  it("ignores a stored object with a missing field", () => {
    window.sessionStorage.setItem(
      `${PROBLEM_FILTERS_KEY_PREFIX}room-a`,
      JSON.stringify({ query: "tree", category: "Trees" }),
    );
    const { result } = renderHook(() => useProblemFilters("room-a"));
    expect(result.current.filters).toEqual({ query: "", category: "", difficulty: "" });
  });

  it("accepts only the known difficulties", () => {
    expect(isDifficultyFilter("")).toBe(true);
    expect(isDifficultyFilter("medium")).toBe(true);
    expect(isDifficultyFilter("Medium")).toBe(false);
    expect(isDifficultyFilter("extreme")).toBe(false);
  });
});
