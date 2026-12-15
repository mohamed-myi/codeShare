import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  createRoom,
  goToProblems,
  joinRoom,
  readEditorCode,
  resetTestState,
  selectProblem,
} from "../support/app";

// Acceptance tests for longrun live-test-fixes task e02-editor, with the real Monaco editor.
// AC-L31: your own selection is a translucent highlight in the theme's text color, not red.
// AC-L32: Ctrl+M (this browser runs on Linux) switches what Tab does, the key wins over
// Monaco's own Tab focus binding, and the hint follows the mode.
// AC-L36: below 768 px the Tab hint sits at the top right of the editor, clear of a notice.

const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 375, height: 800 };
const TAB_KEY = "Control+M";
const INDENT_TEXT = "Press Ctrl+M to make Tab move focus out of the editor";
const FOCUS_TEXT = "Tab moves focus. Press Ctrl+M to make Tab indent.";

function editorLines(page: Page): Locator {
  return page.locator(".monaco-editor .view-lines").first();
}

function tabHint(page: Page): Locator {
  return page.getByTestId("editor-tab-hint");
}

async function hintText(page: Page): Promise<string> {
  return ((await tabHint(page).textContent()) ?? "").replace(/\s+/g, " ").trim();
}

function focusIsInEditor(page: Page): Promise<boolean> {
  return page.evaluate(() => Boolean(document.activeElement?.closest(".monaco-editor")));
}

async function focusEditor(page: Page): Promise<void> {
  await editorLines(page).click({ position: { x: 40, y: 10 } });
  await expect.poll(() => focusIsInEditor(page)).toBe(true);
}

function parseColor(value: string): { r: number; g: number; b: number; a: number } | null {
  const match = value.match(
    /rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+))?\s*\)/,
  );
  if (!match) return null;
  return {
    r: Number(match[1]),
    g: Number(match[2]),
    b: Number(match[3]),
    a: match[4] === undefined ? 1 : Number(match[4]),
  };
}

async function openSolver(page: Page): Promise<void> {
  await createRoom(page, { displayName: "Alice" });
  await goToProblems(page);
  await selectProblem(page, "two-sum");
  await expect(page.getByTestId("solver-page")).toBeVisible();
}

test.describe("Editor theme and Tab mode", () => {
  test.beforeEach(async ({ request }) => {
    await resetTestState(request);
  });

  test("AC-L31: the selected range is a translucent neutral highlight, not red", async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    await openSolver(page);
    await expect(page.locator(".monaco-editor")).toBeVisible();
    await expect.poll(async () => (await readEditorCode(page)).length).toBeGreaterThan(0);

    await focusEditor(page);
    await page.keyboard.press("Control+A");
    const selected = page.locator(".monaco-editor .selected-text");
    await expect(selected.first()).toBeAttached();

    const backgrounds = await selected.evaluateAll((elements) =>
      elements.map((element) => getComputedStyle(element).backgroundColor),
    );
    expect(backgrounds.length).toBeGreaterThan(0);
    for (const background of backgrounds) {
      const color = parseColor(background);
      expect(color, `unreadable selection color ${background}`).not.toBeNull();
      if (!color) continue;
      const isRed = color.r > 150 && color.g < 80 && color.b < 80;
      expect(isRed, `selection is red: ${background}`).toBe(false);
      // The theme's text color plus an alpha: a neutral gray, and translucent.
      expect(Math.abs(color.r - color.g), `selection isn't neutral: ${background}`).toBeLessThan(
        12,
      );
      expect(Math.abs(color.g - color.b), `selection isn't neutral: ${background}`).toBeLessThan(
        12,
      );
      expect(color.a, `selection isn't translucent: ${background}`).toBeLessThan(1);
      expect(color.a).toBeGreaterThan(0);
    }
  });

  test("AC-L32: the Tab mode key wins over Monaco's binding and the hint follows it", async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    await openSolver(page);
    await expect.poll(async () => (await readEditorCode(page)).length).toBeGreaterThan(0);

    await focusEditor(page);
    await expect.poll(() => hintText(page)).toBe(INDENT_TEXT);

    const hint = await tabHint(page).boundingBox();
    const editor = await page.getByTestId("code-editor").boundingBox();
    if (!hint || !editor) throw new Error("Missing editor or hint");
    expect(hint.y + hint.height / 2).toBeGreaterThan(editor.y + editor.height / 2);
    expect(hint.x + hint.width).toBeGreaterThan(editor.x + editor.width / 2);

    // Tab moves focus after the key.
    await page.keyboard.press(TAB_KEY);
    await expect.poll(() => hintText(page)).toBe(FOCUS_TEXT);
    const before = await readEditorCode(page);
    await page.keyboard.press("Tab");
    await expect.poll(() => focusIsInEditor(page)).toBe(false);
    expect(await readEditorCode(page)).toBe(before);

    // The mode stays when the editor gets focus again.
    await focusEditor(page);
    await expect.poll(() => hintText(page)).toBe(FOCUS_TEXT);

    // Pressing the key again goes back: Tab indents and focus stays in the editor.
    await page.keyboard.press(TAB_KEY);
    await expect.poll(() => hintText(page)).toBe(INDENT_TEXT);
    const beforeIndent = await readEditorCode(page);
    await page.keyboard.press("Tab");
    expect(await focusIsInEditor(page)).toBe(true);
    await expect.poll(() => readEditorCode(page)).not.toBe(beforeIndent);
    await expect.poll(() => hintText(page)).toBe(INDENT_TEXT);
  });

  test("the command palette and the keyboard shortcut share one Tab mode", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await openSolver(page);
    await expect.poll(async () => (await readEditorCode(page)).length).toBeGreaterThan(0);
    await focusEditor(page);
    await page.keyboard.press("F1");
    const palette = page.locator(".quick-input-widget");
    await expect(palette).toBeVisible();
    await page.keyboard.insertText("toggle tab key moves focus");
    await expect(palette.locator(".monaco-list-row")).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect.poll(() => hintText(page)).toBe(FOCUS_TEXT);
    await page.keyboard.press("Tab");
    await expect.poll(() => focusIsInEditor(page)).toBe(false);
    await focusEditor(page);
    await page.keyboard.press(TAB_KEY);
    await expect.poll(() => hintText(page)).toBe(INDENT_TEXT);
    const before = await readEditorCode(page);
    await page.keyboard.press("Tab");
    await expect.poll(() => readEditorCode(page)).not.toBe(before);
  });

  test("AC-L36: at 375 px the Tab hint is at the top right, clear of a notice", async ({
    browser,
    page,
  }) => {
    await page.setViewportSize(PHONE);
    const roomCode = await createRoom(page, { displayName: "Alice" });
    const bob = await browser.newPage();
    await bob.setViewportSize(DESKTOP);
    await joinRoom(bob, roomCode, "Bob");

    await goToProblems(page);
    await selectProblem(page, "two-sum");
    await expect(page.getByTestId("solver-page")).toBeVisible();
    await page
      .getByRole("tablist", { name: "Solver panels" })
      .getByRole("tab", { name: "Code" })
      .click();
    await expect(page.locator(".monaco-editor")).toBeVisible();

    // Bob leaving shows an info notice in Alice's notice stack.
    await bob.close();
    const noticeText = page.getByTestId("notice-stack").getByText("Bob left the room");
    await expect(noticeText).toBeVisible({ timeout: 15_000 });

    await focusEditor(page);
    const hint = tabHint(page).getByText(INDENT_TEXT);
    await expect(hint).toBeVisible();
    await expect(noticeText).toBeVisible();

    const editorBox = await page.getByTestId("code-editor").boundingBox();
    const hintBox = await hint.boundingBox();
    const noticeBox = await noticeText.locator("..").boundingBox();
    expect(editorBox).not.toBeNull();
    expect(hintBox).not.toBeNull();
    expect(noticeBox).not.toBeNull();
    if (!editorBox || !hintBox || !noticeBox) return;

    // Top right of the editor.
    expect(hintBox.y + hintBox.height / 2).toBeLessThan(editorBox.y + editorBox.height / 2);
    expect(hintBox.x + hintBox.width).toBeGreaterThan(editorBox.x + editorBox.width / 2);
    expect(hintBox.x + hintBox.width).toBeLessThanOrEqual(PHONE.width);

    const overlaps =
      hintBox.x < noticeBox.x + noticeBox.width &&
      noticeBox.x < hintBox.x + hintBox.width &&
      hintBox.y < noticeBox.y + noticeBox.height &&
      noticeBox.y < hintBox.y + hintBox.height;
    expect(
      overlaps,
      `hint ${JSON.stringify(hintBox)} overlaps notice ${JSON.stringify(noticeBox)}`,
    ).toBe(false);
  });
});
