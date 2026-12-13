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
