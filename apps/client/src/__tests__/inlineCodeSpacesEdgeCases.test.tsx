import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { renderInlineCode } from "../components/InlineCode.tsx";

function codeTexts(text: string, isStreaming = false): (string | null)[] {
  const { container } = render(<p>{renderInlineCode(text, { isStreaming })}</p>);
  return Array.from(container.querySelectorAll("code")).map((c) => c.textContent);
}

describe("renderInlineCode span text edge cases (AC-NF5)", () => {
  it("keeps a span of 1 space", () => {
    expect(codeTexts("on ` ` only")).toEqual([" "]);
  });

  it("keeps a space on only one side", () => {
    expect(codeTexts("`a ` and ` b`")).toEqual(["a ", " b"]);
  });

  it("keeps tabs inside a span", () => {
    expect(codeTexts("`\tx\t`")).toEqual(["\tx\t"]);
  });

  it("keeps the padding of a finished double backtick span while streaming", () => {
    expect(codeTexts("`` a `` then `b", true)).toEqual([" a "]);
  });
});
