/// <reference types="node" />

// Acceptance tests for longrun live-test-fixes task b01-ui-layer (AC-XB1, R-9, R-18).
// The browser check in e2e/tests/80-css-foundations.spec.ts is the real test of
// AC-XB1 (R-17). These checks add to it: they read the text of index.css and the
// rendered class names, since client unit tests run without CSS.

import { readFileSync } from "node:fs";
import path from "node:path";
import type { PendingHintRequest } from "@codeshare/shared";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ProblemHintStatus } from "../components/ProblemHintStatus.tsx";

const INDEX_CSS = readFileSync(path.resolve(__dirname, "..", "index.css"), "utf8");

type StyleRule = { selector: string; atRules: string[] };

/** Every style rule with the at-rule preludes around it, outermost first. */
function styleRules(css: string): StyleRule[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: StyleRule[] = [];
  const stack: string[] = [];
  let prelude = "";
  let quote: string | null = null;
  for (const char of source) {
    if (quote) {
      if (char === quote) quote = null;
      prelude += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      prelude += char;
    } else if (char === "{") {
      const text = prelude.trim().replace(/\s+/g, " ");
      if (!text.startsWith("@")) rules.push({ selector: text, atRules: [...stack] });
      stack.push(text);
      prelude = "";
    } else if (char === "}") {
      stack.pop();
      prelude = "";
    } else if (char === ";") {
      prelude = "";
    } else {
      prelude += char;
    }
  }
  return rules;
}

function isComponentsLayer(atRule: string): boolean {
  return /^@layer\s+components$/.test(atRule);
}

describe("the .ui-* rules sit in the components layer (R-18)", () => {
  const uiRules = styleRules(INDEX_CSS).filter((rule) => /\.ui-[\w-]+/.test(rule.selector));

  it("finds the .ui-* rules in index.css", () => {
    const selectors = uiRules.map((rule) => rule.selector);
    for (const expected of [".ui-flat-button", ".ui-ghost-button", ".ui-ghost-button:hover"]) {
      expect(selectors).toContain(expected);
    }
  });

  it("puts every .ui-* rule inside @layer components", () => {
    const outside = uiRules
      .filter((rule) => !rule.atRules.some(isComponentsLayer))
      .map((rule) => rule.selector);
    expect(outside).toEqual([]);
  });
});

describe("the hint Deny button keeps a hover color (AC-XB1, R-9)", () => {
  const request: PendingHintRequest = {
    requestId: "request-1",
    requestedBy: "user-alice",
    requestedAt: "2026-12-13T09:00:00.000Z",
  };

  function renderConsentCard() {
    render(
      <ProblemHintStatus
        hintsUsed={0}
        hintLimit={3}
        pendingHintRequest={request}
        isHintStreaming={false}
        executionInProgress={false}
        hintTexts={[]}
        streamingHintText=""
        currentUserId="user-bob"
        mode="collaboration"
        onRequestHint={vi.fn()}
        onApproveHint={vi.fn()}
        onDenyHint={vi.fn()}
      />,
    );
    return screen.getByTestId("deny-hint-button");
  }

  it("has a hover text color utility that reads a color token", () => {
    const deny = renderConsentCard();
    const classes = deny.className.split(/\s+/);
    const hoverColors = classes.filter((name) => name.startsWith("hover:text-["));
    expect(hoverColors.length).toBeGreaterThan(0);
    for (const name of hoverColors) {
      expect(name).toMatch(/^hover:text-\[(?:color:)?var\(--color-[\w-]+\)\]$/);
    }
  });

  it("keeps its rest color utility, which differs from the hover color", () => {
    const deny = renderConsentCard();
    const classes = deny.className.split(/\s+/);
    const rest = classes.find((name) => /^text-\[(?:color:)?var\(--color-[\w-]+\)\]$/.test(name));
    const hover = classes.find((name) => name.startsWith("hover:text-["));
    expect(rest).toBeDefined();
    expect(hover).toBeDefined();
    expect(hover?.slice("hover:".length)).not.toBe(rest);
  });
});
