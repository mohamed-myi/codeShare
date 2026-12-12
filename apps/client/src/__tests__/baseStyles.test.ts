/// <reference types="node" />

// Acceptance tests for longrun ux-fixes task t05-base-styles.
// Client tests run without CSS, so these assert on the text of index.css
// in the style of themeContrast.test.ts (see SPEC "How each kind of
// criterion is tested").

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

type CssRule = {
  /** Enclosing at-rule preludes, outermost first, e.g. ["@media (...)"]. */
  atRules: string[];
  /** The rule's prelude: a selector list, or "@utility name". */
  prelude: string;
  /** The individual selectors of a selector list, trimmed. */
  selectors: string[];
  declarations: CssDeclaration[];
};

type CssDeclaration = {
  property: string;
  value: string;
  important: boolean;
};

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function splitTopLevel(input: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let current = "";
  for (const char of input) {
    if (quote) {
      if (char === quote) quote = null;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === "(" || char === "[") {
      depth += 1;
    } else if (char === ")" || char === "]") {
      depth -= 1;
    } else if (char === separator && depth === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  parts.push(current);
  return parts.map((part) => part.trim()).filter(Boolean);
}

function parseDeclarations(body: string): CssDeclaration[] {
  return splitTopLevel(body, ";")
    .map((chunk) => {
      const colon = chunk.indexOf(":");
      if (colon === -1) return null;
      const property = chunk.slice(0, colon).trim().toLowerCase();
      let value = chunk.slice(colon + 1).trim();
      const important = /!important\s*$/i.test(value);
      value = value.replace(/!important\s*$/i, "").trim();
      return { property, value, important };
    })
    .filter((decl): decl is CssDeclaration => decl !== null);
}

/** A small brace-matching parser, enough for index.css. */
function parseCss(css: string, atRules: string[] = []): CssRule[] {
  const source = stripComments(css);
  const rules: CssRule[] = [];
  let index = 0;
  let preludeStart = 0;
  let quote: string | null = null;
  while (index < source.length) {
    const char = source[index];
    if (quote) {
      if (char === quote) quote = null;
      index += 1;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      index += 1;
      continue;
    }
    if (char === ";") {
      // A statement at this level, e.g. @import. Skip it.
      preludeStart = index + 1;
      index += 1;
      continue;
    }
    if (char !== "{") {
      index += 1;
      continue;
    }
    const prelude = source.slice(preludeStart, index).trim();
    let depth = 1;
    let cursor = index + 1;
    let innerQuote: string | null = null;
    while (cursor < source.length && depth > 0) {
      const inner = source[cursor];
      if (innerQuote) {
        if (inner === innerQuote) innerQuote = null;
      } else if (inner === '"' || inner === "'") {
        innerQuote = inner;
      } else if (inner === "{") {
        depth += 1;
      } else if (inner === "}") {
        depth -= 1;
      }
      cursor += 1;
    }
    const body = source.slice(index + 1, cursor - 1);
    const isGroupingAtRule =
      /^@(media|layer|supports|container)\b/i.test(prelude) ||
      (prelude.startsWith("@") && body.includes("{"));
    if (/^@keyframes\b/i.test(prelude)) {
      // Keyframe steps are not rules that select elements.
    } else if (isGroupingAtRule) {
      rules.push(...parseCss(body, [...atRules, prelude]));
    } else {
      rules.push({
        atRules,
        prelude,
        selectors: prelude.startsWith("@")
          ? []
          : splitTopLevel(prelude, ",").map((s) => s.replace(/\s+/g, " ")),
        declarations: parseDeclarations(body),
      });
    }
    index = cursor;
    preludeStart = cursor;
  }
  return rules;
}

const rawCss = readFileSync(path.resolve(__dirname, "../index.css"), "utf8");
const css = stripComments(rawCss);
const rules = parseCss(rawCss);

function themeToken(name: string): string {
  const match = css.match(new RegExp(`${name}:\\s*([^;]+);`));
  if (!match) {
    throw new Error(`Missing theme token: ${name}`);
  }
  return match[1].trim();
}

/** Resolves var(--token) references against the declarations in index.css. */
function resolveValue(value: string, seen = new Set<string>()): string {
  return value.replace(
    /var\(\s*(--[\w-]+)\s*(?:,\s*([^)]+))?\)/g,
    (_whole, name: string, fallback?: string) => {
      if (seen.has(name)) return fallback ?? "";
      const match = css.match(new RegExp(`${name}:\\s*([^;]+);`));
      const next = new Set(seen);
      next.add(name);
      if (match) return resolveValue(match[1].trim(), next);
      return fallback ? resolveValue(fallback.trim(), next) : "";
    },
  );
}

/** Returns the alpha of a color, or null when the value is not a color. */
function colorAlpha(value: string): number | null {
  const color = value.trim().toLowerCase();
  const hex = color.match(/^#([0-9a-f]{3,8})$/);
  if (hex) {
    const digits = hex[1];
    if (digits.length === 8) return Number.parseInt(digits.slice(6), 16) / 255;
    if (digits.length === 4) return Number.parseInt(digits[3] + digits[3], 16) / 255;
    return 1;
  }
  if (/^(white|black)$/.test(color)) return 1;
  const fn = color.match(/^(rgba?|hsla?|oklch|oklab|lab|lch)\((.*)\)$/);
  if (!fn) return null;
  const args = fn[2];
  let alphaText: string | undefined;
  if (args.includes("/")) {
    alphaText = args.split("/")[1]?.trim();
  } else {
    const parts = args.split(",").map((part) => part.trim());
    alphaText = parts.length === 4 ? parts[3] : undefined;
  }
  if (alphaText === undefined) return 1;
  if (alphaText.endsWith("%")) return Number.parseFloat(alphaText) / 100;
  return Number.parseFloat(alphaText);
}

function lengthInPx(value: string): number | null {
  const match = value.trim().match(/^(\d*\.?\d+)(px|rem|em)$/);
  if (!match) return null;
  const amount = Number.parseFloat(match[1]);
  return match[2] === "px" ? amount : amount * 16;
}

function timeInMs(value: string): number | null {
  const match = value.trim().match(/^(\d*\.?\d+)(ms|s)$/);
  if (!match) return null;
  const amount = Number.parseFloat(match[1]);
  return match[2] === "ms" ? amount : amount * 1000;
}

function declaration(rule: CssRule, property: string): CssDeclaration | undefined {
  return [...rule.declarations].reverse().find((decl) => decl.property === property);
}

function topLevelRules(): CssRule[] {
  return rules.filter((rule) => !rule.atRules.some((at) => /^@media\b/i.test(at)));
}

const reducedMotionRules = rules.filter((rule) =>
  rule.atRules.some((at) => /^@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/i.test(at)),
);

/** Width and color of the outline a rule sets, from outline or its longhands. */
function outlineOf(rule: CssRule): { width?: string; color?: string } {
  const result: { width?: string; color?: string } = {};
  const shorthand = declaration(rule, "outline");
  if (shorthand) {
    const resolved = resolveValue(shorthand.value);
    for (const part of splitTopLevel(resolved, " ")) {
      if (lengthInPx(part) !== null || /^0$/.test(part)) result.width = part;
      else if (colorAlpha(part) !== null) result.color = part;
    }
    if (/^(none|0)$/i.test(resolved.trim())) result.width = "0";
  }
  const width = declaration(rule, "outline-width");
  if (width) result.width = resolveValue(width.value).trim();
  const color = declaration(rule, "outline-color");
  if (color) result.color = resolveValue(color.value).trim();
  return result;
}

const GLOBAL_FOCUS_SELECTOR = /^(\*|html \*|:where\([^)]*\)|:root \*)?:focus-visible$/;

describe("AC-F33 focus outline", () => {
  const globalFocusRules = topLevelRules().filter((rule) =>
    rule.selectors.some((selector) => GLOBAL_FOCUS_SELECTOR.test(selector)),
  );

  it("has a global :focus-visible rule", () => {
    expect(globalFocusRules.length).toBeGreaterThan(0);
  });

  it("draws the global focus outline 2px wide", () => {
    const outline = Object.assign({}, ...globalFocusRules.map(outlineOf)) as {
      width?: string;
      color?: string;
    };
    expect(outline.width).toBeDefined();
    expect(lengthInPx(outline.width ?? "")).toBe(2);
  });

  it("draws the global focus outline at 60% opacity or more", () => {
    const outline = Object.assign({}, ...globalFocusRules.map(outlineOf)) as {
      width?: string;
      color?: string;
    };
    expect(outline.color).toBeDefined();
    const alpha = colorAlpha(outline.color ?? "");
    expect(alpha).not.toBeNull();
    expect(alpha ?? 0).toBeGreaterThanOrEqual(0.6);
  });

  it("does not remove the focus outline from inputs", () => {
    const inputSelector =
      /(^|[\s>+~(,])(input|textarea|select)\b|\.ui-line-control\b|\.ui-select-control\b/;
    const offenders = rules
      .filter((rule) =>
        rule.selectors.some((selector) => inputSelector.test(selector) && /:focus/.test(selector)),
      )
      .filter((rule) => {
        const outline = outlineOf(rule);
        const shorthand = declaration(rule, "outline");
        const removes =
          (shorthand && /^(none|0)$/i.test(shorthand.value.trim())) ||
          (outline.width !== undefined && (lengthInPx(outline.width) ?? 0) === 0) ||
          (outline.color !== undefined &&
            (/^transparent$/i.test(outline.color) || colorAlpha(outline.color) === 0));
        return Boolean(removes);
      })
      .map((rule) => rule.prelude);
    expect(offenders).toEqual([]);
  });
});

const ENABLED_BUTTON_SELECTOR = /^button(:enabled|:not\(:disabled\)|:not\(\[disabled\]\))?$/;

describe("AC-F88 pointer cursor on enabled buttons", () => {
  const pointerRules = topLevelRules().filter(
    (rule) =>
      rule.selectors.some((selector) => ENABLED_BUTTON_SELECTOR.test(selector)) &&
      declaration(rule, "cursor")?.value.trim() === "pointer",
  );

  it("sets cursor: pointer on enabled buttons through a base style", () => {
    expect(pointerRules.length).toBeGreaterThan(0);
  });

  it("keeps disabled buttons off the pointer cursor", () => {
    const coversOnlyEnabled = pointerRules.some((rule) =>
      rule.selectors.some(
        (selector) => ENABLED_BUTTON_SELECTOR.test(selector) && selector !== "button",
      ),
    );
    const disabledOverride = topLevelRules().some(
      (rule) =>
        rule.selectors.some((selector) => /^button(:disabled|\[disabled\])$/.test(selector)) &&
        declaration(rule, "cursor") !== undefined &&
        declaration(rule, "cursor")?.value.trim() !== "pointer",
    );
    expect(coversOnlyEnabled || disabledOverride).toBe(true);
  });

  it("does not give enabled button classes a non-pointer cursor", () => {
    const offenders = topLevelRules()
      .filter((rule) =>
        rule.selectors.some(
          (selector) =>
            /button/.test(selector) &&
            !/disabled/.test(selector) &&
            !/^(.*:not\(.*)$/.test(selector),
        ),
      )
      .filter((rule) => {
        const cursor = declaration(rule, "cursor")?.value.trim();
        return cursor !== undefined && cursor !== "pointer";
      })
      .map((rule) => rule.prelude);
    expect(offenders).toEqual([]);
  });
});

describe("AC-F35 minimum control height", () => {
  function minHeightRuleFor(element: "button" | "a"): CssRule | undefined {
    const pattern =
      element === "button" ? /^button(:enabled|:not\([^)]*\))?$/ : /^a(\[href\]|:link|:any-link)?$/;
    return topLevelRules().find(
      (rule) =>
        rule.selectors.some((selector) => pattern.test(selector)) &&
        declaration(rule, "min-height") !== undefined,
    );
  }

  it("gives every button a minimum height of at least 24px", () => {
    const rule = minHeightRuleFor("button");
    expect(rule).toBeDefined();
    const value = resolveValue(declaration(rule as CssRule, "min-height")?.value ?? "");
    expect(lengthInPx(value)).not.toBeNull();
    expect(lengthInPx(value) ?? 0).toBeGreaterThanOrEqual(24);
  });

  it("gives every link a minimum height of at least 24px", () => {
    const rule = minHeightRuleFor("a");
    expect(rule).toBeDefined();
    const value = resolveValue(declaration(rule as CssRule, "min-height")?.value ?? "");
    expect(lengthInPx(value)).not.toBeNull();
    expect(lengthInPx(value) ?? 0).toBeGreaterThanOrEqual(24);
  });

  it("sets the minimum height through 1 base style for buttons and links", () => {
    const button = minHeightRuleFor("button");
    const link = minHeightRuleFor("a");
    expect(button).toBeDefined();
    expect(button).toBe(link);
  });

  it("does not shrink button classes below 24px", () => {
    const offenders = rules
      .filter((rule) => rule.selectors.some((selector) => /button/.test(selector)))
      .filter((rule) =>
        ["min-height", "height", "max-height"].some((property) => {
          const decl = declaration(rule, property);
          if (!decl) return false;
          const px = lengthInPx(resolveValue(decl.value));
          return px !== null && px < 24;
        }),
      )
      .map((rule) => rule.prelude);
    expect(offenders).toEqual([]);
  });
});

describe("AC-F68 text colors", () => {
  it("sets secondary text to 72% opacity", () => {
    expect(colorAlpha(themeToken("--color-text-secondary"))).toBeCloseTo(0.72, 5);
  });

  it("sets tertiary text to 58% opacity", () => {
    expect(colorAlpha(themeToken("--color-text-tertiary"))).toBeCloseTo(0.58, 5);
  });

  it("keeps secondary and tertiary text the same base color", () => {
    const base = (value: string) => value.replace(/\s+/g, "").replace(/,[^,]*\)$/, ")");
    expect(base(themeToken("--color-text-secondary"))).toBe(
      base(themeToken("--color-text-tertiary")),
    );
  });
});

describe("AC-F82 and R-10 reduced motion", () => {
  const universalRules = reducedMotionRules.filter((rule) => rule.selectors.includes("*"));

  function universalDeclaration(property: string): CssDeclaration | undefined {
    return universalRules
      .map((rule) => declaration(rule, property))
      .filter((decl): decl is CssDeclaration => decl !== undefined)
      .pop();
  }

  it("has a reduced-motion rule for every element and pseudo-element", () => {
    const selectors = new Set(universalRules.flatMap((rule) => rule.selectors));
    expect(selectors.has("*")).toBe(true);
    expect(selectors.has("*::before")).toBe(true);
    expect(selectors.has("*::after")).toBe(true);
  });

  it("stops or shortens every animation, overriding utilities and inline styles", () => {
    const animation = universalDeclaration("animation");
    const duration = universalDeclaration("animation-duration");
    const iterations = universalDeclaration("animation-iteration-count");
    const stopped = animation !== undefined && /^none$/i.test(animation.value);
    if (stopped) {
      expect(animation?.important).toBe(true);
      return;
    }
    expect(duration).toBeDefined();
    expect(duration?.important).toBe(true);
    expect(timeInMs(duration?.value ?? "")).not.toBeNull();
    expect(timeInMs(duration?.value ?? "") ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(10);
    // Spinners and pulses repeat forever; a short duration alone would flicker.
    expect(iterations?.value.trim()).toBe("1");
    expect(iterations?.important).toBe(true);
  });

  it("stops or shortens every transition, overriding utilities and inline styles", () => {
    const transition = universalDeclaration("transition");
    const duration = universalDeclaration("transition-duration");
    const stopped = transition !== undefined && /^none$/i.test(transition.value);
    if (stopped) {
      expect(transition?.important).toBe(true);
      return;
    }
    expect(duration).toBeDefined();
    expect(duration?.important).toBe(true);
    expect(timeInMs(duration?.value ?? "")).not.toBeNull();
    expect(timeInMs(duration?.value ?? "") ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(10);
  });
});

describe("AC-F84 dvh full-height layouts", () => {
  function utilityBody(name: string): CssDeclaration[] | undefined {
    return rules.find((rule) => new RegExp(`^@utility\\s+${name}$`).test(rule.prelude))
      ?.declarations;
  }

  it("does not use 100vh anywhere in index.css", () => {
    expect(css).not.toMatch(/100vh/);
  });

  it("redefines h-screen to use dvh", () => {
    const body = utilityBody("h-screen");
    expect(body).toBeDefined();
    expect(body?.find((d) => d.property === "height")?.value).toBe("100dvh");
  });

  it("redefines min-h-screen to use dvh", () => {
    const body = utilityBody("min-h-screen");
    expect(body).toBeDefined();
    expect(body?.find((d) => d.property === "min-height")?.value).toBe("100dvh");
  });

  it("sizes the body and app screen with dvh", () => {
    const minHeights = topLevelRules()
      .filter((rule) => rule.selectors.some((s) => s === "body" || s === ".app-screen"))
      .map((rule) => declaration(rule, "min-height")?.value.trim())
      .filter(Boolean);
    expect(minHeights.length).toBeGreaterThan(0);
    for (const value of minHeights) {
      expect(value).toBe("100dvh");
    }
  });
});

describe("R-9 tokens", () => {
  it("draws the focus outline from a token, not a hard-coded color", () => {
    const focusRules = topLevelRules().filter((rule) =>
      rule.selectors.some((selector) => GLOBAL_FOCUS_SELECTOR.test(selector)),
    );
    const colorSources = focusRules.flatMap((rule) =>
      ["outline", "outline-color"]
        .map((property) => declaration(rule, property)?.value)
        .filter((value): value is string => value !== undefined),
    );
    expect(colorSources.length).toBeGreaterThan(0);
    for (const value of colorSources) {
      expect(value).toMatch(/var\(--color-[\w-]+\)/);
      expect(value).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
    }
  });
});
