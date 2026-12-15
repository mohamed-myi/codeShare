/// <reference types="node" />

import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const root = path.resolve(__dirname, "../..");
const source = (name: string) => readFileSync(path.join(root, name), "utf8");
const init = "theme-init-v1.js";
const meta = document.createElement("meta");
meta.name = "theme-color";

function media(light: boolean) {
  const query = new EventTarget();
  Object.assign(query, { matches: light });
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => query),
  );
  return (matches: boolean) => query.dispatchEvent(Object.assign(new Event("change"), { matches }));
}

beforeEach(() => {
  vi.resetModules();
  meta.content = "";
  document.head.append(meta);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  delete document.documentElement.dataset.theme;
  meta.remove();
});

function check(expected: string) {
  expect(document.documentElement.dataset.theme).toBe(expected);
  expect(meta.content).toBe(expected === "dark" ? "#09090b" : "#ffffff");
}

it("loads a blocking, versioned script in the head and bumps its URL for immutable cache changes", () => {
  const html = new DOMParser().parseFromString(source("index.html"), "text/html");
  const script = html.head.querySelector("script");
  expect(script?.getAttribute("src")).toBe(`/${init}`);
  for (const attr of ["async", "defer", "type"]) expect(script?.hasAttribute(attr)).toBe(false);
  expect(
    createHash("sha256")
      .update(source(`public/${init}`))
      .digest("hex"),
  ).toBe("0139d1d89dce28cbc9c1a291695fad128de24a4d2d66a0306d098c1adffcfc21");
});

describe.each(["init script", "store"])("%s", (kind) => {
  async function run() {
    if (kind === "init script") {
      runInNewContext(source(`public/${init}`), { window, document, localStorage });
    } else (await import("../lib/theme.ts")).startTheme();
  }
  it.each([
    ["light", false, "light"],
    ["dark", true, "dark"],
    ["other", true, "light"],
    ["", false, "dark"],
  ] as const)("resolves %s", async (stored, light, expected) => {
    media(light);
    if (stored) localStorage.setItem("codeshare:theme", stored);
    await run();
    check(expected);
    if (stored === "other")
      expect(window.matchMedia).toHaveBeenCalledWith("(prefers-color-scheme: light)");
  });
  it.each([
    undefined,
    () => {
      throw Error("unavailable");
    },
  ])("defaults to dark without media access", async (fn) => {
    vi.stubGlobal("matchMedia", fn);
    await run();
    check("dark");
  });
  it("still follows the device when storage throws", async () => {
    media(true);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw Error("blocked");
    });
    await run();
    check("light");
  });
});

it.each([
  true,
  false,
])("stops following the device after a choice, writable=%s", async (writable) => {
  const change = media(false);
  if (!writable)
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw Error("blocked");
    });
  const store = await import("../lib/theme.ts");
  store.startTheme();
  const listener = vi.fn();
  const unsub = store.subscribe(listener);
  change(true);
  check("light");
  expect(store.getTheme()).toBe("light");
  store.setTheme("dark");
  change(true);
  check("dark");
  expect(listener).toHaveBeenCalledTimes(2);
  expect(localStorage.getItem("codeshare:theme")).toBe(writable ? "dark" : null);
  unsub();
});

it("honors another tab's stored choice on a device change", async () => {
  const change = media(false);
  const store = await import("../lib/theme.ts");
  store.startTheme();
  localStorage.setItem("codeshare:theme", "dark");
  change(true);
  check("dark");
});

it("avoids hardcoded colors outside the token blocks and editor", () => {
  const literal = /#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})\b|\b(?:rgba?|hsla?|oklch)\(/i;
  const css = source("src/index.css")
    .replace(/(?:@theme static|:root\[data-theme="light"\])\s*\{[^}]+\}/g, "")
    .replace(/url\("data:[^"]+"\)|\/\*[\s\S]*?\*\//g, "");
  expect(css.match(literal)).toBeNull();
  for (const [, declaration] of css.matchAll(
    /(?:color|background|border|outline|shadow|fill|stroke)[-a-z]*:\s*([^;{}]+);/g,
  )) {
    for (const word of declaration.match(/(?<![\w-])[a-z]+(?![\w-])/gi) ?? []) {
      const style = document.createElement("div").style;
      style.color = word;
      if (style.color)
        expect(["transparent", "currentcolor", "inherit", "initial", "unset", "revert"]).toContain(
          style.color,
        );
    }
  }
  const palette =
    /-(?:white|black|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3})(?=[\s/"'`])/;
  for (const file of readdirSync(path.join(root, "src"), { recursive: true, encoding: "utf8" })) {
    if (!/\.tsx?$/.test(file) || file.includes("__tests__") || file === "components/CodeEditor.tsx")
      continue;
    let content = source(`src/${file}`);
    if (file === "lib/theme.ts") content = content.replace("#09090b", "").replace("#ffffff", "");
    expect(content.match(literal), file).toBeNull();
    expect(content.match(palette), file).toBeNull();
  }
});

it("keeps the user's choice when storage writes succeed but reads are denied", async () => {
  const change = media(false);
  const store = await import("../lib/theme.ts");
  store.startTheme();
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw Error("denied");
  });
  store.setTheme("light");
  change(false);
  check("light");
});

it("subscribes to legacy media queries", async () => {
  const addListener = vi.fn();
  vi.stubGlobal("matchMedia", () => ({ matches: true, addListener }));
  const store = await import("../lib/theme.ts");
  store.startTheme();
  check("light");
  addListener.mock.calls[0][0]({ matches: false });
  check("dark");
});
