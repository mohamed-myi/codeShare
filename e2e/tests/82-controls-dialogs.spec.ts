import { type Browser, expect, type Locator, type Page, test } from "@playwright/test";
import {
  createRoom,
  goToProblems,
  goToSolver,
  joinRoom,
  openImportDialog,
  resetTestState,
  selectProblem,
  setStubScenario,
} from "../support/app";

// Controls and dialogs (longrun live-test-fixes, task b04-controls-dialogs), checked against real
// boxes in a browser (R-17): AC-L22a, AC-L22b, AC-XB4, AC-L21, AC-XB5, AC-L24, AC-L25 and AC-L58.
// The scorecard comes from the e2e AI stub (f03), which lets a test pick a long summary.

const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 375, height: 740 };
const HEIGHT = 800;
/** Room for subpixel rounding. */
const TOLERANCE_PX = 1;
const MIN_TARGET_PX = 24;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

async function boxOf(locator: Locator): Promise<Box> {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  if (!box) throw new Error("The element has no box");
  return box;
}

async function expectAtLeast24By24(locator: Locator, name: string): Promise<void> {
  const box = await boxOf(locator);
  expect(box.width, `${name} is at least 24 px wide`).toBeGreaterThanOrEqual(
    MIN_TARGET_PX - TOLERANCE_PX,
  );
  expect(box.height, `${name} is at least 24 px high`).toBeGreaterThanOrEqual(
    MIN_TARGET_PX - TOLERANCE_PX,
  );
}

/** The gap between a button's text and its left and right edges. */
async function textSideSpace(locator: Locator): Promise<{ left: number; right: number }> {
  await expect(locator).toBeVisible();
  return locator.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const text = range.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    return { left: text.left - box.left, right: box.right - text.right };
  });
}

async function expectSideSpace(locator: Locator, name: string, minimum: number): Promise<void> {
  const space = await textSideSpace(locator);
  expect(space.left, `${name}: space left of its text`).toBeGreaterThanOrEqual(
    minimum - TOLERANCE_PX,
  );
  expect(space.right, `${name}: space right of its text`).toBeGreaterThanOrEqual(
    minimum - TOLERANCE_PX,
  );
}

async function expectInsideViewport(page: Page, locator: Locator, name: string): Promise<void> {
  const box = await boxOf(locator);
  const viewport = page.viewportSize();
  if (!viewport) throw new Error("The page has no viewport size");
  expect(box.x, `${name} starts inside the viewport`).toBeGreaterThanOrEqual(-TOLERANCE_PX);
  expect(box.y, `${name} starts inside the viewport`).toBeGreaterThanOrEqual(-TOLERANCE_PX);
  expect(box.x + box.width, `${name} ends inside the viewport`).toBeLessThanOrEqual(
    viewport.width + TOLERANCE_PX,
  );
  expect(box.y + box.height, `${name} ends inside the viewport`).toBeLessThanOrEqual(
    viewport.height + TOLERANCE_PX,
  );
}

function header(page: Page): Locator {
  return page.getByTestId("room-header");
}

/** Without a share sheet, Share opens the room code dialog on every platform. */
async function withoutShareSheet(page: Page): Promise<void> {
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "share", { value: undefined, configurable: true });
  });
}

async function newInterviewRoom(
  browser: Browser,
  page: Page,
): Promise<{ candidate: Page; roomCode: string }> {
  await page.setViewportSize(DESKTOP);
  const roomCode = await createRoom(page, { displayName: "Ivy", mode: "interview" });
  const candidate = await browser.newPage();
  await joinRoom(candidate, roomCode, "Cole");
  await goToProblems(page);
  await selectProblem(page, "two-sum");
  await goToSolver(page);
  return { candidate, roomCode };
}

test.describe("Controls and dialogs", () => {
  test.beforeEach(async ({ request }) => {
    await resetTestState(request);
  });

  test("AC-L22a, AC-L24: icon-only buttons are at least 24 by 24 px, and the Share dialog keeps 16 px from the screen edges", async ({
    page,
  }) => {
    await withoutShareSheet(page);
    await page.setViewportSize(DESKTOP);
    await createRoom(page, { displayName: "Alice" });
    await goToProblems(page);
    await selectProblem(page, "two-sum");

    // 1280 px: the Solver toolbar's panel toggles and "?" Help.
    await expectAtLeast24By24(page.getByTestId("toggle-problem-panel"), "Problem panel toggle");
    await expectAtLeast24By24(page.getByTestId("toggle-results-panel"), "Results panel toggle");
    await expectAtLeast24By24(header(page).getByRole("button", { name: "Help" }), "Help");
    await expectAtLeast24By24(header(page).getByRole("button", { name: "Dark mode" }), "Dark mode");

    for (const width of [1280, 375]) {
      await page.setViewportSize({ width, height: HEIGHT });
      await header(page).getByTestId("room-code").click();
      const dialog = page.getByTestId("room-code-modal");
      await expect(dialog).toBeVisible();
      await expectAtLeast24By24(
        dialog.getByRole("button", { name: "Close" }),
        `Share Close at ${width} px`,
      );
      await expectAtLeast24By24(
        dialog.getByRole("button", { name: "Copy room code" }),
        `Copy room code at ${width} px`,
      );
      await expectAtLeast24By24(
        dialog.getByRole("button", { name: "Copy shareable link" }),
        `Copy shareable link at ${width} px`,
      );

      if (width === 375) {
        const box = await boxOf(dialog);
        expect(box.x, "Share dialog: space on the left").toBeGreaterThanOrEqual(16 - TOLERANCE_PX);
        expect(
          width - (box.x + box.width),
          "Share dialog: space on the right",
        ).toBeGreaterThanOrEqual(16 - TOLERANCE_PX);
      }
      await dialog.getByRole("button", { name: "Close" }).click();
      await expect(dialog).toBeHidden();
    }

    // 375 px: the menu header's "Room menu" button.
    await page.setViewportSize(PHONE);
    await expectAtLeast24By24(header(page).getByRole("button", { name: "Room menu" }), "Room menu");
  });

  test("AC-L21, AC-XB5: Cancel in the Leave and Import dialogs has space beside its text", async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    await createRoom(page, { displayName: "Alice" });
    await goToProblems(page);
    await selectProblem(page, "two-sum");

    await header(page).getByRole("button", { name: "Leave room" }).click();
    const leave = page.getByRole("dialog", { name: "Leave this room?" });
    await expect(leave).toBeVisible();
    // At least 24 px wider than its text: 12 px on each side.
    await expectSideSpace(leave.getByRole("button", { name: "Cancel" }), "Leave Cancel", 12);
    await leave.getByRole("button", { name: "Cancel" }).click();
    await expect(leave).toBeHidden();

    await openImportDialog(page);
    const cancelImport = page.getByTestId("cancel-import-button");
    await expectSideSpace(cancelImport, "Import Cancel", 12);
    await cancelImport.click();
    await expect(page.getByTestId("import-dialog")).toBeHidden();
  });

  test("AC-XB4: Dismiss notice on the room error notice is at least 24 by 24 px", async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    await createRoom(page, { displayName: "Alice" });
    await goToProblems(page);
    await selectProblem(page, "two-sum");
    await page.getByTestId("results-tab-testcases").click();

    // The room allows 3 custom test cases in the browser tests; the 4th raises the error notice.
    for (let index = 0; index < 4; index += 1) {
      await page.getByTestId("custom-input-nums").fill("[1,2]");
      await page.getByTestId("custom-input-target").fill("3");
      await page.getByTestId("custom-expected-output").fill("[0,1]");
      await page.getByTestId("add-custom-testcase-button").click();
    }

    const notice = page.getByTestId("room-error-notice");
    await expect(notice).toContainText("Custom test case limit");
    await expectAtLeast24By24(
      notice.getByRole("button", { name: "Dismiss notice" }),
      "Dismiss notice",
    );
  });

  test("AC-L25, AC-L22b: the target form is inside the viewport, and Set and Cancel are 24 by 24 px with 12 px beside their text", async ({
    browser,
    page,
  }) => {
    const { candidate } = await newInterviewRoom(browser, page);
    const form = page.getByRole("form", { name: "Interview target" });

    // Below 1280 px an interview room uses the menu header, and the form opens from the menu.
    for (const width of [320, 375, 768, 1024]) {
      await page.setViewportSize({ width, height: HEIGHT });
      await header(page).getByRole("button", { name: "Room menu" }).click();
      await page.getByRole("menuitem", { name: "Add target" }).click();
      await expectInsideViewport(page, form, `Target form at ${width} px`);
      if (width === 375) {
        for (const name of ["Set", "Cancel"]) {
          const button = form.getByRole("button", { name, exact: true });
          await expectAtLeast24By24(button, `${name} at ${width} px`);
          await expectSideSpace(button, `${name} at ${width} px`, 12);
        }
      }
      await form.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(form).toBeHidden();
    }

    // At 1280 px the full header has the Target button, and the form opens under the timer.
    await page.setViewportSize(DESKTOP);
    await header(page).getByRole("button", { name: "Add interview target" }).click();
    await expectInsideViewport(page, form, "Target form at 1280 px");
    for (const name of ["Set", "Cancel"]) {
      const button = form.getByRole("button", { name, exact: true });
      await expectAtLeast24By24(button, `${name} at 1280 px`);
      await expectSideSpace(button, `${name} at 1280 px`, 12);
    }
    await form.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(form).toBeHidden();

    await candidate.close();
  });

  test("AC-XB4, AC-L58: Close scorecard is 24 by 24 px, and a long summary takes the full width with its toggle below", async ({
    browser,
    page,
    request,
  }) => {
    await setStubScenario(request, { openai: { summary: "long" } });
    const { candidate } = await newInterviewRoom(browser, page);

    const column = page.getByTestId("interviewer-column");
    await column.getByRole("button", { name: "Start AI interview" }).click();
    await page
      .getByRole("dialog", { name: "Start the AI interviewer?" })
      .getByRole("button", { name: "Start" })
      .click();
    const panel = page.getByTestId("interviewer-panel");
    await expect(panel).toBeVisible({ timeout: 15_000 });

    await panel.getByRole("button", { name: "End interview" }).click();
    await page
      .getByRole("dialog", { name: "End the interview and create the scorecard?" })
      .getByRole("button", { name: "End interview" })
      .click();

    const scorecard = page.getByTestId("scorecard-modal");
    await expect(scorecard).toBeVisible({ timeout: 30_000 });
    await expectAtLeast24By24(
      scorecard.getByRole("button", { name: "Close scorecard" }),
      "Close scorecard at 1280 px",
    );

    // The active dialog and its state must survive switching to the phone layout.
    await scorecard.getByRole("button", { name: "Show full summary" }).click();
    await page.setViewportSize(PHONE);
    await expect(page.getByTestId("solver-action-bar")).toBeAttached();
    const collapse = scorecard.getByRole("button", { name: "Show less" });
    await expect(collapse).toBeFocused();
    await collapse.click();
    await expectAtLeast24By24(
      scorecard.getByRole("button", { name: "Close scorecard" }),
      "Close scorecard at 375 px",
    );
    const summary = scorecard.getByTestId("scorecard-summary");
    const toggle = scorecard.getByRole("button", { name: "Show full summary" });
    await expect(toggle).toBeVisible();
    const layout = await summary.evaluate((element) => {
      // The content area is the scrolling body of the dialog, inside its side padding.
      let area = element.parentElement;
      while (area && getComputedStyle(area).overflowY !== "auto") area = area.parentElement;
      if (!area) return null;
      const style = getComputedStyle(area);
      const contentWidth =
        area.clientWidth -
        Number.parseFloat(style.paddingLeft) -
        Number.parseFloat(style.paddingRight);
      return { summaryWidth: element.getBoundingClientRect().width, contentWidth };
    });
    expect(layout, "the summary sits in the dialog's scrolling content area").not.toBeNull();
    expect(
      Math.abs((layout?.summaryWidth ?? 0) - (layout?.contentWidth ?? -100)),
      `the summary is as wide as the content area: ${JSON.stringify(layout)}`,
    ).toBeLessThanOrEqual(TOLERANCE_PX);

    const summaryBox = await boxOf(summary);
    const toggleBox = await boxOf(toggle);
    expect(toggleBox.y, "Show full summary starts at or below the summary").toBeGreaterThanOrEqual(
      summaryBox.y + summaryBox.height - TOLERANCE_PX,
    );

    await candidate.close();
  });
});
