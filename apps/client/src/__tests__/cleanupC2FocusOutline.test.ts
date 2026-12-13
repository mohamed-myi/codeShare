/// <reference types="node" />
// Cleanup group c2, entry 16: the focus ring lives in the base layer, so any Tailwind outline
// utility would win over it. No component may use one.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC_DIR = path.resolve(__dirname, "..");
const INDEX_CSS = path.join(SRC_DIR, "index.css");
// AC-XE9: a :focus or :focus-visible rule (not :focus-within) that sets the outline to none or 0.
const FOCUS_SELECTOR = /:focus(?:-visible)?(?![\w-])/;
const HIDDEN_OUTLINE =
  /(?:^|[;{\s])outline(?:-style|-width)?\s*:\s*(?:none|0(?:px)?)\s*(?:!important)?\s*(?:;|$)/;
// Any variant prefix (a run without spaces or quotes that ends in ":", such as focus:,
// group-hover/item:, data-[state=open]: or [&>input]:), then the utility, with the
// important modifier allowed before or after it.
const OUTLINE_UTILITY =
  /(?:^|[\s"'`{])(?:[^\s"'`]*:)?!?(outline-none|outline-hidden|outline-0)!?(?![\w-])/;

/** The innermost CSS rules whose selector has a focus state and whose body hides the outline. */
function cssOffenders(css: string): string[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  return [...source.matchAll(/([^{};]+)\{([^{}]*)\}/g)]
    .filter(
      ([, selector = "", body = ""]) => FOCUS_SELECTOR.test(selector) && HIDDEN_OUTLINE.test(body),
    )
    .map(([, selector = ""]) => selector.trim());
}

function tsxFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : tsxFiles(full);
    return entry.name.endsWith(".tsx") ? [full] : [];
  });
}

describe("no utility hides the focus ring", () => {
  it("finds source files to check", () => {
    expect(tsxFiles(SRC_DIR).length).toBeGreaterThan(10);
  });

  it("matches the utilities it looks for, with and without a variant", () => {
    for (const sample of [
      'className="outline-none"',
      'className="px-2 focus:outline-none"',
      'className="focus-visible:outline-hidden"',
      "className={`md:hover:outline-0 text-sm`}",
      'className="group-hover/item:outline-none"',
      'className="peer-focus/field:outline-hidden"',
      'className="data-[state=open]:outline-hidden"',
      'className="[&>input]:outline-0"',
      'className="aria-invalid:outline-none"',
      'className="!outline-none"',
      'className="outline-none!"',
      'className="focus:!outline-0"',
      'className="hover:outline-hidden!"',
      'className="data-[state=open]:!outline-none"',
      "cn('text-sm', 'aria-invalid:!outline-none')",
    ]) {
      expect(OUTLINE_UTILITY.test(sample), sample).toBe(true);
    }
    for (const sample of [
      'className="outline-2"',
      'className="outline-offset-0"',
      'className="group-hover/item:outline-2"',
      'className="data-[state=open]:outline-offset-0"',
      'className="!outline-2"',
      'className="outline-offset-2!"',
      'className="[&>input]:outline-dashed"',
    ]) {
      expect(OUTLINE_UTILITY.test(sample), sample).toBe(false);
    }
  });

  it("finds no outline-none, outline-hidden or outline-0 in any component", () => {
    const offenders = tsxFiles(SRC_DIR).flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .map((line, index) => ({ line, index }))
        .filter(({ line }) => OUTLINE_UTILITY.test(line))
        .map(({ index }) => `${path.relative(SRC_DIR, file)}:${index + 1}`),
    );

    expect(offenders).toEqual([]);
  });

  it("flags a :focus or :focus-visible rule that hides the outline, and only that", () => {
    for (const sample of [
      ".a:focus-visible { outline: none; }",
      ".a:focus { color: red; outline: 0 }",
      "@media (hover: hover) { .b:focus-visible { outline-style: none; } }",
    ]) {
      expect(cssOffenders(sample), sample).not.toEqual([]);
    }
    for (const sample of [
      ":focus-visible { outline: 2px solid red; outline-offset: 3px; }",
      ".a:hover { outline: none; }",
      ".a:focus-within { outline: none; }",
      "/* .a:focus-visible { outline: none; } */",
    ]) {
      expect(cssOffenders(sample), sample).toEqual([]);
    }
  });

  // focusGuardVariantForms.test.ts runs a copy of this file in a project without the stylesheet.
  it.skipIf(!existsSync(INDEX_CSS))(
    "finds no :focus or :focus-visible rule in index.css that hides the outline",
    () => {
      expect(cssOffenders(readFileSync(INDEX_CSS, "utf8"))).toEqual([]);
    },
  );
});
