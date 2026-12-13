/// <reference types="node" />
// Acceptance tests for longrun live-test-fixes task e01-solver-panels (CSS text part).
// AC-XE9: the focus outline guard also scans index.css and fails on any rule that sets
// `outline: none` or `outline: 0` for a :focus or :focus-visible state.
// AC-XE3 and R-9: the resize handle line colors are `color-mix` of the `--color-accent` token,
// with no hard-coded color. The rendered colors are checked in e2e/tests/90-solver-panels.spec.ts.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const INDEX_CSS = path.resolve(__dirname, "..", "index.css");

interface Declaration {
  /** The selectors and at-rule preludes that enclose the declaration, outermost first. */
  context: string[];
  text: string;
  line: number;
}

/** Splits a stylesheet into declarations with the block preludes around each of them. */
function declarations(css: string): Declaration[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "));
  const found: Declaration[] = [];
  const stack: string[] = [];
  let current = "";
  let line = 1;
  let startLine = 1;
  let quote: string | null = null;

  const flush = () => {
    const text = current.trim();
    if (text !== "") found.push({ context: [...stack], text, line: startLine });
    current = "";
  };

  for (const char of source) {
    if (char === "\n") line += 1;
    if (quote) {
      current += char;
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
      continue;
    }
    if (current.trim() === "" && !/\s/.test(char)) startLine = line;
    if (char === "{") {
      stack.push(current.trim());
      current = "";
    } else if (char === ";") {
      flush();
    } else if (char === "}") {
      flush();
      stack.pop();
    } else {
      current += char;
    }
  }
  return found;
}

const HIDES_OUTLINE =
  /^(?:outline\s*:\s*(?:none|0(?:px)?)|outline-style\s*:\s*none|outline-width\s*:\s*0(?:px)?)\s*(?:!important)?$/i;
const APPLIES_HIDDEN_OUTLINE = /^@apply\b.*(?:^|[\s:])!?(?:outline-none|outline-0)!?(?![\w-])/i;
// :focus and :focus-visible, but not :focus-within, which is a state of an ancestor.
const FOCUS_STATE = /:focus(?:-visible)?(?![\w-])/;

function offenders(css: string): string[] {
  return declarations(css)
    .filter(
      ({ context, text }) =>
        (HIDES_OUTLINE.test(text) || APPLIES_HIDDEN_OUTLINE.test(text)) &&
        context.some((prelude) => !prelude.startsWith("@") && FOCUS_STATE.test(prelude)),
    )
    .map(({ context, text, line }) => `index.css:${line} ${context.join(" > ")} { ${text} }`);
}

describe("AC-XE9: no rule in index.css hides the focus outline", () => {
  it("finds no :focus or :focus-visible rule in index.css that sets outline none or 0", () => {
    // The guard catches the forms it looks for.
    for (const sample of [
      ".a:focus-visible { outline: none; }",
      ".a:focus { outline: 0 }",
      ".a:focus-visible { outline:0px !important; }",
      "@layer components { .b:hover, .b:focus-visible { color: red; outline: none; } }",
      "@media (min-width: 768px) { .c:focus { outline-style: none; } }",
      ".d { &:focus-visible { outline: none; } }",
      ".e:focus-visible { @apply outline-none; }",
      "/* note */ .f:focus-visible::before { outline: 0; }",
    ]) {
      expect(offenders(sample), sample).not.toEqual([]);
    }
    // And leaves rules that keep or don't touch the outline alone.
    for (const sample of [
      ":focus-visible { outline: 2px solid var(--color-focus-ring); outline-offset: 3px; }",
      ".a:hover { outline: none; }",
      ".a:focus-within { outline: none; }",
      ".a:focus-visible { outline-offset: 0; }",
      '.a[data-x="a:focus;"] { color: red; }',
      "/* .a:focus-visible { outline: none; } */",
    ]) {
      expect(offenders(sample), sample).toEqual([]);
    }

    const css = readFileSync(INDEX_CSS, "utf8");
    expect(declarations(css).length).toBeGreaterThan(50);
    expect(offenders(css)).toEqual([]);
  });
});

// A color written as a literal: hex, or an rgb(), rgba(), hsl() or hsla() function.
const COLOR_LITERAL = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\s*\(/i;
const ACCENT_MIX = /color-mix\(\s*in\s+srgb\s*,\s*var\(\s*--color-accent\s*\)/i;

describe("AC-XE3: the resize handle line colors come from the accent token", () => {
  it("uses color-mix of --color-accent and no color literal in the handle rules", () => {
    const handleDeclarations = declarations(readFileSync(INDEX_CSS, "utf8")).filter(({ context }) =>
      context.some((prelude) => prelude.includes("solver-resize-handle")),
    );
    expect(handleDeclarations.length).toBeGreaterThan(0);

    const literals = handleDeclarations
      .filter(({ text }) => COLOR_LITERAL.test(text))
      .map(({ context, text, line }) => `index.css:${line} ${context.join(" > ")} { ${text} }`);
    expect(literals).toEqual([]);

    const colorDeclarations = handleDeclarations.filter(({ text }) =>
      /^(?:background(?:-color)?|box-shadow|border(?:-[a-z]+)*-color|border(?:-[a-z]+)?)\s*:/i.test(
        text,
      ),
    );
    expect(colorDeclarations.some(({ text }) => ACCENT_MIX.test(text))).toBe(true);
  });
});
