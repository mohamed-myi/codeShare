/// <reference types="node" />

// The idle label must stay hidden in the real editor (AC-D2). Monaco sets
// `node.style.visibility = "inherit"` on each content widget node when it
// renders it, so the idle rule has to win over that inline style.

import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const rawCss = readFileSync(path.resolve(__dirname, "../../index.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

function idleRuleBody(): string {
  const match = rawCss.match(/\.remote-cursor-label-idle\s*\{([^}]*)\}/);
  expect(match, ".remote-cursor-label-idle is not defined in index.css").not.toBeNull();
  return match?.[1] ?? "";
}

describe("remote cursor idle label CSS", () => {
  afterEach(() => {
    document.head.innerHTML = "";
    document.body.innerHTML = "";
  });

  it("hides with an !important declaration so Monaco's inline visibility can't override it", () => {
    expect(idleRuleBody()).toMatch(/visibility\s*:\s*hidden\s*!important/);
  });

  it("computes as hidden after Monaco writes an inline visibility on the node", () => {
    const style = document.createElement("style");
    style.textContent = `.remote-cursor-label-idle {${idleRuleBody()}}`;
    document.head.appendChild(style);

    const node = document.createElement("div");
    node.className = "remote-cursor-label remote-cursor-label-idle";
    node.style.visibility = "inherit";
    document.body.appendChild(node);

    expect(getComputedStyle(node).visibility).toBe("hidden");
  });

  it("stays visible under the inline style once the idle class is removed", () => {
    const style = document.createElement("style");
    style.textContent = `.remote-cursor-label-idle {${idleRuleBody()}}`;
    document.head.appendChild(style);

    const node = document.createElement("div");
    node.className = "remote-cursor-label";
    node.style.visibility = "inherit";
    document.body.appendChild(node);

    expect(getComputedStyle(node).visibility).not.toBe("hidden");
  });
});
