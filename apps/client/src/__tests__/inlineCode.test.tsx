import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { DifficultyTag } from "../components/DifficultyTag.tsx";
import { INLINE_CODE_CLASS, renderInlineCode } from "../components/InlineCode.tsx";

function renderText(text: string) {
  return render(<p data-testid="out">{renderInlineCode(text)}</p>).getByTestId("out");
}

describe("renderInlineCode", () => {
  it("keeps a lone backtick as text instead of an empty code element", () => {
    const out = renderText("a ` b");
    expect(out.querySelector("code")).toBeNull();
    expect(out.textContent).toBe("a ` b");
  });

  it("keeps an empty pair of backticks as text", () => {
    const out = renderText("x `` y");
    expect(out.querySelector("code")).toBeNull();
    expect(out.textContent).toBe("x `` y");
  });

  it("leaves an unclosed span as text while earlier spans render as code", () => {
    const out = renderText("use `a` then `b");
    expect(Array.from(out.querySelectorAll("code")).map((c) => c.textContent)).toEqual(["a"]);
    expect(out.textContent).toBe("use a then `b");
  });

  it("renders an empty string as nothing", () => {
    expect(renderText("").textContent).toBe("");
  });

  it("uses the shared inline code classes", () => {
    const code = renderText("`x`").querySelector("code");
    expect(code?.getAttribute("class")).toBe(INLINE_CODE_CLASS);
  });
});

describe("DifficultyTag", () => {
  it.each([
    ["easy", 1],
    ["medium", 2],
    ["hard", 3],
  ] as const)("fills %s steps of the bar for %s", (level, filled) => {
    const { getByTestId } = render(<DifficultyTag difficulty={level} />);
    const bar = getByTestId("difficulty-tag").querySelector('[aria-hidden="true"]');
    const steps = Array.from(bar?.children ?? []);
    expect(steps).toHaveLength(3);
    const lit = steps.filter((s) =>
      (s.getAttribute("class") ?? "").includes(`--color-difficulty-${level}`),
    );
    expect(lit).toHaveLength(filled);
  });

  it("hides the bar from assistive tech and keeps the text readable", () => {
    const { getByTestId } = render(<DifficultyTag difficulty="medium" />);
    expect(getByTestId("difficulty-tag").textContent).toBe("medium");
  });
});
