import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { formatPageTitle, usePageTitle } from "../hooks/usePageTitle.ts";

beforeEach(() => {
  document.title = "stale";
});

describe("formatPageTitle", () => {
  it("returns the site name alone when given no parts", () => {
    expect(formatPageTitle()).toBe("CodeShare");
  });

  it("joins parts most specific first and ends with the site name", () => {
    expect(formatPageTitle("Two Sum", "abc-xyz")).toBe("Two Sum | abc-xyz | CodeShare");
  });

  it("drops missing and blank parts so no stray separator is left", () => {
    expect(formatPageTitle("Problems", undefined)).toBe("Problems | CodeShare");
    expect(formatPageTitle(null, "  ", "Status")).toBe("Status | CodeShare");
  });

  it("trims whitespace around parts", () => {
    expect(formatPageTitle("  Join room abc-xyz ")).toBe("Join room abc-xyz | CodeShare");
  });
});

describe("usePageTitle", () => {
  it("sets the document title and follows changes to its parts", () => {
    const { rerender } = renderHook(({ part }: { part: string }) => usePageTitle(part), {
      initialProps: { part: "Two Sum" },
    });
    expect(document.title).toBe("Two Sum | CodeShare");

    rerender({ part: "Contains Duplicate" });
    expect(document.title).toBe("Contains Duplicate | CodeShare");
  });

  it("keeps HTML-looking text literal", () => {
    renderHook(() => usePageTitle("<b>bold</b>"));
    expect(document.title).toBe("<b>bold</b> | CodeShare");
    expect(document.head.querySelector("title b")).toBeNull();
  });
});
