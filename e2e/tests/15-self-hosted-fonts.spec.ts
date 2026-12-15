import { expect, type Request, test } from "@playwright/test";

// AC-L1a: the 4 font faces load from the page's own origin, and the page
// sends no request to Google Fonts.

const GOOGLE_FONT_HOSTS = ["fonts.googleapis.com", "fonts.gstatic.com"];

const FACES = [
  { family: "Space Grotesk", weight: "400", stem: "space-grotesk-latin-400-normal" },
  { family: "Space Grotesk", weight: "500", stem: "space-grotesk-latin-500-normal" },
  { family: "JetBrains Mono", weight: "400", stem: "jetbrains-mono-latin-400-normal" },
  { family: "JetBrains Mono", weight: "500", stem: "jetbrains-mono-latin-500-normal" },
];

function isGoogleFontsRequest(request: Request): boolean {
  return GOOGLE_FONT_HOSTS.includes(new URL(request.url()).hostname);
}

test.describe("self-hosted fonts", () => {
  test("loads the 4 font faces from the page's own origin and nothing from Google", async ({
    page,
  }) => {
    const requests: Request[] = [];
    page.on("request", (request) => requests.push(request));
    const fontResponses: { url: string; status: number }[] = [];
    page.on("response", (response) => {
      if (new URL(response.url()).pathname.endsWith(".woff2")) {
        fontResponses.push({ url: response.url(), status: response.status() });
      }
    });
    // Keep the test fast if a Google request is still made; the request event
    // still records it.
    await page.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort());

    await page.goto("/");
    await page.getByTestId("home-page").waitFor();
    const pageOrigin = new URL(page.url()).origin;

    const loaded = await page.evaluate(async (faces) => {
      const results: { family: string; weight: string; count: number }[] = [];
      for (const face of faces) {
        const matched = await document.fonts.load(`${face.weight} 16px "${face.family}"`, "Ab1");
        results.push({ family: face.family, weight: face.weight, count: matched.length });
      }
      await document.fonts.ready;
      return results;
    }, FACES);
    for (const result of loaded) {
      expect(
        result.count,
        `${result.family} ${result.weight} matched a @font-face`,
      ).toBeGreaterThan(0);
    }

    const faceStates = await page.evaluate(() =>
      Array.from(document.fonts, (face) => ({
        family: face.family.replace(/^["']|["']$/g, ""),
        weight: face.weight,
        status: face.status,
        display: face.display,
      })),
    );
    for (const face of FACES) {
      expect(
        faceStates.some(
          (state) =>
            state.family === face.family &&
            state.weight === face.weight &&
            state.status === "loaded" &&
            state.display === "swap",
        ),
        `${face.family} ${face.weight} loaded with font-display: swap`,
      ).toBe(true);
    }

    const sameOriginFonts = fontResponses.filter(
      (response) => new URL(response.url).origin === pageOrigin && response.status < 400,
    );
    for (const face of FACES) {
      expect(
        sameOriginFonts.some((response) => new URL(response.url).pathname.includes(face.stem)),
        `${face.stem} woff2 fetched from ${pageOrigin}`,
      ).toBe(true);
    }
    expect(fontResponses.filter((response) => new URL(response.url).origin !== pageOrigin)).toEqual(
      [],
    );

    expect(requests.filter(isGoogleFontsRequest).map((request) => request.url())).toEqual([]);
  });
});

test("Home loads without downloading the Solver's editor bundle", async ({ page }) => {
  const editorAssets: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (/\/assets\/monaco-.*\.(js|css)$/.test(pathname)) editorAssets.push(pathname);
  });
  await page.goto("/");
  await expect(page.getByTestId("home-page")).toBeVisible();
  expect(editorAssets).toEqual([]);
});
