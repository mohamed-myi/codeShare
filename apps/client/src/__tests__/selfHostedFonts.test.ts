/// <reference types="node" />

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const clientRoot = path.resolve(__dirname, "../..");
const indexCssPath = path.join(clientRoot, "src/index.css");
const indexHtmlPath = path.join(clientRoot, "index.html");
const fontsDir = path.join(clientRoot, "src/assets/fonts");
const publicFontsDir = path.join(clientRoot, "public/fonts");

interface FontFaceCase {
  family: string;
  weight: string;
  file: string;
}

const FONT_FACES: FontFaceCase[] = [
  { family: "Space Grotesk", weight: "400", file: "space-grotesk-latin-400-normal.woff2" },
  { family: "Space Grotesk", weight: "500", file: "space-grotesk-latin-500-normal.woff2" },
  { family: "JetBrains Mono", weight: "400", file: "jetbrains-mono-latin-400-normal.woff2" },
  { family: "JetBrains Mono", weight: "500", file: "jetbrains-mono-latin-500-normal.woff2" },
];

const LICENSE_FILES = [
  { file: "OFL-space-grotesk.txt", font: "Space Grotesk" },
  { file: "OFL-jetbrains-mono.txt", font: "JetBrains Mono" },
];

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function fontFaceBlocks(css: string): string[] {
  return Array.from(stripComments(css).matchAll(/@font-face\s*\{([^}]*)\}/g), (match) => match[1]);
}

function declaration(block: string, property: string): string | undefined {
  const match = block.match(new RegExp(`(?:^|;|\\s)${property}\\s*:\\s*([^;]+)`));
  return match?.[1].trim();
}

function unquote(value: string): string {
  return value.replace(/^["']|["']$/g, "");
}

function findFace(css: string, face: FontFaceCase): string | undefined {
  return fontFaceBlocks(css).find((block) => {
    const family = declaration(block, "font-family");
    const weight = declaration(block, "font-weight");
    return (
      family !== undefined &&
      unquote(family) === face.family &&
      weight === face.weight &&
      (declaration(block, "src") ?? "").includes(face.file)
    );
  });
}

describe("self-hosted fonts (AC-L1a)", () => {
  const css = readFileSync(indexCssPath, "utf8");

  it("declares exactly the 4 font faces with @font-face rules", () => {
    const families = fontFaceBlocks(css).map((block) =>
      unquote(declaration(block, "font-family") ?? ""),
    );
    expect(families.filter((family) => family === "Space Grotesk")).toHaveLength(2);
    expect(families.filter((family) => family === "JetBrains Mono")).toHaveLength(2);
  });

  it.each(
    FONT_FACES,
  )("declares $family $weight from a local woff2 file with font-display: swap", (face) => {
    const block = findFace(css, face);
    expect(block, `@font-face for ${face.family} ${face.weight}`).toBeDefined();
    const source = declaration(block ?? "", "src") ?? "";

    expect(declaration(block ?? "", "font-display")).toBe("swap");
    expect(declaration(block ?? "", "font-style") ?? "normal").toBe("normal");
    expect(source).toMatch(
      new RegExp(`url\\(\\s*["']?\\./assets/fonts/${face.file.replace(/\./g, "\\.")}["']?\\s*\\)`),
    );
    expect(source).toMatch(/format\(\s*["']woff2["']\s*\)/);
    expect(source).not.toMatch(/https?:|\/\//);
  });

  it.each(FONT_FACES)("ships $file as a woff2 file under src/assets/fonts", ({ file }) => {
    const filePath = path.join(fontsDir, file);
    expect(existsSync(filePath), filePath).toBe(true);

    const bytes = readFileSync(filePath);
    expect(bytes.subarray(0, 4).toString("latin1")).toBe("wOF2");
    expect(bytes.length).toBeGreaterThan(1000);
  });

  it.each(
    LICENSE_FILES,
  )("ships the SIL Open Font License text for $font as $file under public/fonts", ({
    file,
    font,
  }) => {
    const filePath = path.join(publicFontsDir, file);
    expect(existsSync(filePath), filePath).toBe(true);

    const text = readFileSync(filePath, "utf8");
    expect(text).toMatch(/SIL OPEN FONT LICENSE/i);
    expect(text).toMatch(/Version 1\.1/);
    expect(text.toLowerCase()).toContain(font.toLowerCase());
  });

  it("index.html has no link to Google Fonts", () => {
    const html = readFileSync(indexHtmlPath, "utf8");

    expect(html).not.toContain("fonts.googleapis.com");
    expect(html).not.toContain("fonts.gstatic.com");
  });
});
