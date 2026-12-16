import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import { beforeAll, describe, expect, it } from "vitest";
import { registerSecurityHeaders } from "../plugins/securityHeaders.js";
import { createTestConfig } from "./helpers/configHelper.js";

// AC-XC11: the client entry files may only load resources that the server's
// Content Security Policy allows for that kind of resource.

const clientRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../client");
const INDEX_HTML = path.join(clientRoot, "index.html");
const INDEX_CSS = path.join(clientRoot, "src/index.css");

type ResourceKind = "style" | "font" | "img" | "script";

interface ResourceLoad {
  file: string;
  kind: ResourceKind;
  url: string;
}

type Policy = Map<string, string[]>;

async function fetchServerPolicy(): Promise<string> {
  const app = Fastify();
  await registerSecurityHeaders(app, createTestConfig({ NODE_ENV: "production" }));
  app.get("/", async () => ({ ok: true }));
  await app.ready();
  const response = await app.inject({ method: "GET", url: "/" });
  await app.close();
  const header = response.headers["content-security-policy"];
  if (typeof header !== "string") {
    throw new Error("Server sent no Content-Security-Policy header");
  }
  return header;
}

function parsePolicy(header: string): Policy {
  const policy: Policy = new Map();
  for (const part of header.split(";")) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name && !policy.has(name.toLowerCase())) {
      policy.set(name.toLowerCase(), sources);
    }
  }
  return policy;
}

function sourcesFor(policy: Policy, kind: ResourceKind): string[] {
  return policy.get(`${kind}-src`) ?? policy.get("default-src") ?? [];
}

// The page origin stands in for 'self'. Relative paths and bare module
// specifiers (bundled by Vite) resolve to it.
const PAGE_ORIGIN = "https://codeshare.test";

function isAllowed(policy: Policy, kind: ResourceKind, rawUrl: string): boolean {
  const sources = sourcesFor(policy, kind);
  const trimmed = rawUrl.trim();
  const schemeMatch = trimmed.match(/^([a-z][a-z0-9+.-]*):/i);
  const scheme = schemeMatch ? `${schemeMatch[1].toLowerCase()}:` : null;

  if (scheme && scheme !== "http:" && scheme !== "https:") {
    // data:, blob: and similar only match a scheme source.
    return sources.includes(scheme);
  }

  const isAbsolute = scheme !== null || trimmed.startsWith("//");
  const target = new URL(isAbsolute ? trimmed : "/", PAGE_ORIGIN);
  if (!isAbsolute || target.origin === PAGE_ORIGIN) {
    if (sources.includes("'self'")) {
      return true;
    }
  }

  return sources.some((source) => {
    if (source === "*") {
      return true;
    }
    if (source === target.protocol) {
      return true;
    }
    if (source.startsWith("'")) {
      return false;
    }
    const sourceUrl = source.includes("://") ? source : `${target.protocol}//${source}`;
    let parsed: URL;
    try {
      parsed = new URL(sourceUrl.replace("://*.", "://wildcard."));
    } catch {
      return false;
    }
    if (parsed.protocol !== target.protocol || parsed.port !== target.port) {
      return false;
    }
    if (source.includes("://*.") || source.startsWith("*.")) {
      const suffix = parsed.hostname.slice("wildcard".length);
      return target.hostname.endsWith(suffix);
    }
    return parsed.hostname === target.hostname;
  });
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

// Reads every url(...) token. A quoted value is read up to its closing quote,
// so text inside a data: URL (including a nested url(...)) is skipped.
function readUrlTokens(css: string): { url: string; index: number }[] {
  const tokens: { url: string; index: number }[] = [];
  const pattern = /url\(\s*/gi;
  let match = pattern.exec(css);
  while (match) {
    const start = match.index + match[0].length;
    const quote = css[start];
    let value: string;
    let end: number;
    if (quote === '"' || quote === "'") {
      end = css.indexOf(quote, start + 1);
      value = css.slice(start + 1, end === -1 ? undefined : end);
    } else {
      end = css.indexOf(")", start);
      value = css.slice(start, end === -1 ? undefined : end);
    }
    tokens.push({ url: value.trim(), index: match.index });
    pattern.lastIndex = end === -1 ? css.length : end + 1;
    match = pattern.exec(css);
  }
  return tokens;
}

function fontFaceRanges(css: string): [number, number][] {
  return Array.from(css.matchAll(/@font-face\s*\{[^}]*\}/gi), (match) => [
    match.index,
    match.index + match[0].length,
  ]);
}

function cssResourceLoads(file: string, rawCss: string): ResourceLoad[] {
  const css = stripCssComments(rawCss);
  const loads: ResourceLoad[] = [];
  const importRanges: [number, number][] = [];

  for (const match of css.matchAll(/@import\s+(?:url\(\s*)?(["']?)([^"')\s;]+)\1/gi)) {
    loads.push({ file, kind: "style", url: match[2] });
    importRanges.push([match.index, match.index + match[0].length]);
  }

  const faces = fontFaceRanges(css);
  for (const token of readUrlTokens(css)) {
    if (importRanges.some(([from, to]) => token.index >= from && token.index < to)) {
      continue;
    }
    const inFontFace = faces.some(([from, to]) => token.index >= from && token.index < to);
    loads.push({ file, kind: inFontFace ? "font" : "img", url: token.url });
  }
  return loads;
}

function attribute(tag: string, name: string): string | undefined {
  const match = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return match ? (match[1] ?? match[2] ?? match[3]) : undefined;
}

function htmlResourceLoads(file: string, rawHtml: string): ResourceLoad[] {
  const html = rawHtml.replace(/<!--[\s\S]*?-->/g, "");
  const loads: ResourceLoad[] = [];

  for (const [tag] of html.matchAll(/<link\b[^>]*>/gi)) {
    const href = attribute(tag, "href");
    if (!href) {
      continue;
    }
    const rels = (attribute(tag, "rel") ?? "").toLowerCase().split(/\s+/);
    const as = (attribute(tag, "as") ?? "").toLowerCase();
    if (rels.includes("stylesheet")) {
      loads.push({ file, kind: "style", url: href });
    } else if (rels.includes("icon") || rels.includes("apple-touch-icon")) {
      loads.push({ file, kind: "img", url: href });
    } else if (rels.includes("modulepreload")) {
      loads.push({ file, kind: "script", url: href });
    } else if (rels.includes("preload") || rels.includes("prefetch")) {
      const kind: ResourceKind | undefined =
        as === "font"
          ? "font"
          : as === "style"
            ? "style"
            : as === "script"
              ? "script"
              : as === "image"
                ? "img"
                : undefined;
      if (kind) {
        loads.push({ file, kind, url: href });
      }
    }
  }

  for (const [tag] of html.matchAll(/<script\b[^>]*>/gi)) {
    const src = attribute(tag, "src");
    if (src) {
      loads.push({ file, kind: "script", url: src });
    }
  }

  for (const [tag] of html.matchAll(/<img\b[^>]*>/gi)) {
    const src = attribute(tag, "src");
    if (src) {
      loads.push({ file, kind: "img", url: src });
    }
  }

  for (const match of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    loads.push(...cssResourceLoads(file, match[1]));
  }

  return loads;
}

function violations(policy: Policy, loads: ResourceLoad[]): string[] {
  return loads
    .filter((load) => !isAllowed(policy, load.kind, load.url))
    .map(
      (load) =>
        `${load.file}: ${load.kind} ${load.url.slice(0, 120)} is not allowed by ${load.kind}-src ${sourcesFor(policy, load.kind).join(" ")}`,
    );
}

describe("client entry files and the server Content Security Policy (AC-XC11)", () => {
  let policy: Policy;

  beforeAll(async () => {
    policy = parsePolicy(await fetchServerPolicy());
  });

  it("index.html and index.css load only resources the policy allows", () => {
    const loads = [
      ...htmlResourceLoads("apps/client/index.html", readFileSync(INDEX_HTML, "utf8")),
      ...cssResourceLoads("apps/client/src/index.css", readFileSync(INDEX_CSS, "utf8")),
    ];

    expect(loads.length).toBeGreaterThan(0);
    expect(violations(policy, loads)).toEqual([]);
  });

  it("allows only self-hosted scripts with no inline code", () => {
    expect(policy.get("script-src")).toEqual(["'self'"]);
    for (const [tag] of readFileSync(INDEX_HTML, "utf8").matchAll(/<script\b[^>]*>/gi)) {
      const src = attribute(tag, "src");
      expect(src).toBeTruthy();
      expect(new URL(src ?? "", PAGE_ORIGIN).origin).toBe(PAGE_ORIGIN);
    }
  });

  describe("guard sensitivity", () => {
    it("flags a stylesheet link to Google Fonts in index.html", () => {
      const loads = htmlResourceLoads(
        "index.html",
        '<link href="https://fonts.googleapis.com/css2?family=Space+Grotesk&display=swap" rel="stylesheet" />',
      );
      expect(violations(policy, loads)).toHaveLength(1);
    });

    it("flags a font file from another origin in index.css", () => {
      const loads = cssResourceLoads(
        "index.css",
        '@font-face { font-family: "X"; src: url(https://fonts.gstatic.com/x.woff2) format("woff2"); }',
      );
      expect(loads).toEqual([
        { file: "index.css", kind: "font", url: "https://fonts.gstatic.com/x.woff2" },
      ]);
      expect(violations(policy, loads)).toHaveLength(1);
    });

    it("flags an image and a script from another origin", () => {
      const loads = [
        ...cssResourceLoads(
          "index.css",
          ".a { background: url('https://cdn.example.com/a.png'); }",
        ),
        ...htmlResourceLoads("index.html", '<script src="https://cdn.example.com/a.js"></script>'),
        ...cssResourceLoads("index.css", '@import url("https://cdn.example.com/a.css");'),
      ];
      expect(violations(policy, loads)).toHaveLength(3);
    });

    it("does not treat text inside a data: URL as an origin", () => {
      const css =
        ".noise { background-image: url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'%3E%3Crect filter='url(%23n)'/%3E%3C/svg%3E\"); }";
      const loads = cssResourceLoads("index.css", css);
      expect(loads).toHaveLength(1);
      expect(loads[0]?.url.startsWith("data:")).toBe(true);
      expect(violations(policy, loads)).toEqual([]);
    });

    it("allows same-origin files, bundled imports and relative font paths", () => {
      const loads = [
        ...htmlResourceLoads(
          "index.html",
          '<link rel="icon" href="/favicon.svg" /><script type="module" src="/src/main.tsx"></script>',
        ),
        ...cssResourceLoads(
          "index.css",
          '@import "tailwindcss"; @font-face { src: url("./assets/fonts/a.woff2") format("woff2"); }',
        ),
      ];
      expect(loads).toHaveLength(4);
      expect(violations(policy, loads)).toEqual([]);
    });
  });
});
