import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  buildImportedProblemUrl,
  createRoom,
  goToProblems,
  goToSolver,
  importProblem,
  joinRoom,
  readEditorCode,
  resetTestState,
  selectProblem,
  setStubScenario,
  uniqueImportSlug,
} from "../support/app";

// AC-XB1 (longrun live-test-fixes, task b01-ui-layer): a Tailwind utility on an
// element that also has a `.ui-*` class sets its property. Checked against
// computed styles in a real browser (R-17).

const DESKTOP = { width: 1280, height: 800 };

async function computed(locator: Locator, properties: string[]): Promise<Record<string, string>> {
  return locator.evaluate((element, props) => {
    const style = window.getComputedStyle(element);
    return Object.fromEntries(props.map((prop) => [prop, style.getPropertyValue(prop)]));
  }, properties);
}

/** The computed color a token resolves to on this page. */
async function tokenColor(page: Page, token: string): Promise<string> {
  return page.evaluate((name) => {
    const probe = document.createElement("span");
    probe.style.color = `var(${name})`;
    document.body.appendChild(probe);
    const color = window.getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, token);
}

test.describe("CSS foundations: utilities win over .ui-* rules", () => {
  test.use({ viewport: DESKTOP });

  test.beforeEach(async ({ request }) => {
    await resetTestState(request);
  });

  test("Submit and Run take the padding their utilities set", async ({ page }) => {
    await createRoom(page, { displayName: "Alice" });
    await goToProblems(page);
    await selectProblem(page, "two-sum");
    await expect.poll(() => readEditorCode(page)).toContain("def twoSum");

    const submit = page.getByTestId("submit-code-button");
    const run = page.getByTestId("run-code-button");
    await expect(submit).toBeVisible();
    await expect(run).toBeVisible();

    // Submit is `ui-flat-button px-3 py-1.5 text-xs`.
    expect(
      await computed(submit, ["padding-left", "padding-right", "padding-top", "padding-bottom"]),
    ).toEqual({
      "padding-left": "12px",
      "padding-right": "12px",
      "padding-top": "6px",
      "padding-bottom": "6px",
    });

    // Run is `ui-ghost-button px-0 py-1.5 text-xs`.
    expect(await computed(run, ["padding-top", "padding-bottom"])).toEqual({
      "padding-top": "6px",
      "padding-bottom": "6px",
    });
  });

  test("the hint Deny button takes its color utility and still changes color on hover", async ({
    browser,
    page,
    request,
  }) => {
    await setStubScenario(request, {
      groq: { chunks: ["Consider how to normalize equivalent inputs."] },
    });
    const roomCode = await createRoom(page, { displayName: "Alice" });
    const bobContext = await browser.newContext({ viewport: DESKTOP, reducedMotion: "reduce" });
    const bob = await bobContext.newPage();
    try {
      await joinRoom(bob, roomCode, "Bob");

      await goToProblems(page);
      await importProblem(page, buildImportedProblemUrl(uniqueImportSlug("css-deny")));
      await goToSolver(page);
      await goToSolver(bob);

      const infoText = await tokenColor(bob, "--color-info-text");
      const deny = bob.getByTestId("deny-hint-button");

      await page.getByRole("button", { name: /request hint/i }).click();
      await expect(bob.getByTestId("hint-consent-card")).toBeVisible();

      // The consent card closes after a short timeout in the e2e setup, so
      // read the rest and hover colors straight after it appears. Reduced
      // motion stops the color transition, so the hover color is final.
      await bob.mouse.move(0, 0);
      const rest = (await computed(deny, ["color"])).color;
      await deny.hover();
      const hovered = (await computed(deny, ["color"])).color;

      // At rest the utility `text-[var(--color-info-text)]` applies.
      expect(rest).toBe(infoText);
      // While hovered the color differs from the color at rest.
      expect(hovered).not.toBe(rest);
    } finally {
      await bobContext.close();
    }
  });
});

// AC-XB2 (longrun live-test-fixes, task b02-mono-font): monospace text uses the app's
// monospace font. Tailwind compiles `font-[var(--font-family-mono)]` to a font-weight, and
// `font-mono` uses Tailwind's default stack, so these checks read the computed font-family
// in a real browser (R-17).

/** The computed font-family that the `--font-family-mono` token resolves to on this page. */
async function tokenFontFamily(page: Page): Promise<string> {
  return page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.fontFamily = "var(--font-family-mono)";
    document.body.appendChild(probe);
    const family = window.getComputedStyle(probe).fontFamily;
    probe.remove();
    return family;
  });
}

async function fontFamily(locator: Locator): Promise<string> {
  return (await computed(locator, ["font-family"]))["font-family"] ?? "";
}

const STARTS_WITH_JETBRAINS_MONO = /^\s*["']?JetBrains Mono["']?\s*(,|$)/;

async function expectAppMonoFont(locator: Locator, label: string): Promise<void> {
  await expect(locator, label).toBeVisible();
  expect(await fontFamily(locator), label).toMatch(STARTS_WITH_JETBRAINS_MONO);
}

test.describe("CSS foundations: monospace text uses the app's monospace font", () => {
  test.use({ viewport: DESKTOP });

  test.beforeEach(async ({ request }) => {
    await resetTestState(request);
  });

  test("the token stack starts with JetBrains Mono", async ({ page }) => {
    await page.goto("/");
    expect(await tokenFontFamily(page)).toMatch(STARTS_WITH_JETBRAINS_MONO);
  });

  test("the Home room code field uses JetBrains Mono", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("tab-join").click();
    await expectAppMonoFont(page.getByTestId("room-code-input"), "Home room code field");
  });

  test("the room code in the header and in the Share dialog uses JetBrains Mono", async ({
    page,
  }) => {
    const roomCode = await createRoom(page, { displayName: "Alice" });
    const share = page.getByTestId("room-code");
    await expectAppMonoFont(share.getByText(roomCode, { exact: true }), "header room code");

    await share.click();
    await expectAppMonoFont(page.getByTestId("modal-room-code"), "Share dialog room code");
  });

  test("the interview timer uses JetBrains Mono", async ({ browser, page }) => {
    const roomCode = await createRoom(page, { displayName: "Ivy", mode: "interview" });
    const candidate = await browser.newPage();
    try {
      await joinRoom(candidate, roomCode, "Cara");
      // The first problem pick starts the interview timer.
      await goToProblems(page);
      await selectProblem(page, "two-sum");
      await expectAppMonoFont(
        page.getByTestId("room-header").getByRole("timer"),
        "interview timer",
      );
    } finally {
      await candidate.close();
    }
  });

  test("a test case value and the custom test case fields use JetBrains Mono", async ({ page }) => {
    await createRoom(page, { displayName: "Alice" });
    await goToProblems(page);
    await selectProblem(page, "two-sum");
    await page.getByTestId("results-tab-testcases").click();

    const panel = page.getByTestId("testcases-panel");
    const expectedValue = panel
      .getByText("Expected:", { exact: true })
      .first()
      .locator("xpath=following-sibling::span[1]");
    await expectAppMonoFont(expectedValue, "test case expected value");
    await expectAppMonoFont(page.getByTestId("custom-input-nums"), "custom test case input");
    await expectAppMonoFont(
      page.getByTestId("custom-expected-output"),
      "custom test case expected output",
    );
  });

  test("font-mono text on the Status page uses the app's monospace stack", async ({ page }) => {
    await page.goto("/status");
    const token = await tokenFontFamily(page);

    const tileValue = page
      .getByRole("region", { name: "Live counters" })
      .getByText("Active rooms", { exact: true })
      .locator("xpath=following-sibling::span[1]");
    await expect(tileValue).toBeVisible();
    expect(await fontFamily(tileValue), "Status tile value").toBe(token);

    await page.getByText("Server details", { exact: true }).click();
    const circuitName = page.getByLabel("Dependency circuits").locator("dt").first();
    await expect(circuitName).toBeVisible();
    expect(await fontFamily(circuitName), "circuit name").toBe(token);
  });
});
