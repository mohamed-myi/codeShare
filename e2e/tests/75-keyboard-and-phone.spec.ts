import { expect, type Locator, type Page, test } from "@playwright/test";
import { createRoom, goToProblems, joinRoom, resetTestState, selectProblem } from "../support/app";

const PHONE = { width: 375, height: 740 };
const DESKTOP = { width: 1280, height: 720 };
const TAB_PRESSES = 8;

function focusIsInside(dialog: Locator): Promise<boolean> {
  return dialog.evaluate((element) => element.contains(document.activeElement));
}

function hasHorizontalOverflow(page: Page): Promise<boolean> {
  return page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
}

/**
 * Opens a dialog from the keyboard and checks AC-F29 to AC-F32: focus moves inside,
 * Tab and Shift+Tab stay inside, Escape closes it, and focus returns to `returnTo`.
 */
async function checkDialogKeyboard(
  page: Page,
  options: { open: () => Promise<void>; name: string; returnTo: Locator },
): Promise<void> {
  await options.open();
  const dialog = page.getByRole("dialog", { name: options.name });
  await expect(dialog).toBeVisible();
  await expect.poll(() => focusIsInside(dialog)).toBe(true);

  for (const key of ["Tab", "Shift+Tab"]) {
    for (let press = 0; press < TAB_PRESSES; press += 1) {
      await page.keyboard.press(key);
      expect(await focusIsInside(dialog), `${key} press ${press + 1} left the dialog`).toBe(true);
    }
  }

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(options.returnTo).toBeFocused();
}

function pressOn(page: Page, control: Locator) {
  return async () => {
    await control.focus();
    await page.keyboard.press("Enter");
  };
}

test.describe("Keyboard use of dialogs", () => {
  test.beforeEach(async ({ request }) => {
    await resetTestState(request);
  });

  test("the Import, Share, Help and Leave dialogs trap focus, close on Escape and return focus", async ({
    page,
  }) => {
    // Without a share sheet, Share opens the room code dialog on every platform.
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, "share", { value: undefined, configurable: true });
    });
    await page.setViewportSize(DESKTOP);
    await createRoom(page, { displayName: "Alice" });
    await goToProblems(page);
    await selectProblem(page, "two-sum");

    const importButton = page.getByTestId("solver-import-button");
    await checkDialogKeyboard(page, {
      open: pressOn(page, importButton),
      name: "Import problem",
      returnTo: importButton,
    });
    // The URL field is the Import dialog's chosen first focus.
    await pressOn(page, importButton)();
    await expect(page.getByTestId("import-url-input")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(importButton).toBeFocused();

    const shareButton = page.getByTestId("room-code");
    await checkDialogKeyboard(page, {
      open: pressOn(page, shareButton),
      name: "Share room",
      returnTo: shareButton,
    });

    const helpButton = page.getByTestId("help-button");
    await checkDialogKeyboard(page, {
      open: pressOn(page, helpButton),
      name: "How this room works",
      returnTo: helpButton,
    });

    const leaveButton = page.getByTestId("leave-room-button");
    await checkDialogKeyboard(page, {
      open: pressOn(page, leaveButton),
      name: "Leave this room?",
      returnTo: leaveButton,
    });
    // Escape cancelled the leave, so the room is still open.
    await expect(page.getByTestId("solver-page")).toBeVisible();
  });

  test("a dialog opened from the phone menu returns focus to the menu button", async ({ page }) => {
    await page.setViewportSize(PHONE);
    await createRoom(page, { displayName: "Alice" });

    const menuButton = page.getByTestId("header-menu-button");
    await checkDialogKeyboard(page, {
      open: async () => {
        await menuButton.focus();
        await page.keyboard.press("Enter");
        const help = page.getByRole("menuitem", { name: "Help" });
        await expect(page.getByRole("menuitem").first()).toBeFocused();
        // ArrowUp wraps to the theme checkbox, immediately after Help.
        await page.keyboard.press("ArrowUp");
        await expect(page.getByRole("menuitemcheckbox", { name: "Dark mode" })).toBeFocused();
        await page.keyboard.press("ArrowUp");
        await expect(help).toBeFocused();
        await page.keyboard.press("Enter");
        const title = page.getByRole("heading", { name: "How this room works" });
        await expect(title).toBeFocused();
        await expect(title).toBeInViewport({ ratio: 1 });
        await expect(page.getByTestId("help-dialog")).toHaveJSProperty("scrollTop", 0);
      },
      name: "How this room works",
      returnTo: menuButton,
    });
  });
});

test.describe("Phone width", () => {
  test.beforeEach(async ({ request }) => {
    await resetTestState(request);
  });

  test("the Solver shows 1 panel at a time with Run and Submit in a bottom bar", async ({
    page,
  }) => {
    await page.setViewportSize(PHONE);
    await createRoom(page, { displayName: "Alice" });
    await goToProblems(page);
    await selectProblem(page, "two-sum");
    await expect(page.getByTestId("solver-page")).toBeVisible();

    const tablist = page.getByRole("tablist", { name: "Solver panels" });
    await expect(tablist.getByRole("tab")).toHaveText(["Problem", "Code", "Results"]);

    for (const name of ["Problem", "Code", "Results"]) {
      const tab = tablist.getByRole("tab", { name });
      await tab.click();
      await expect(tab).toHaveAttribute("aria-selected", "true");
      // Results contains its own tab list and exactly one visible child panel (AC-L40b).
      const panel = page.getByRole("tabpanel", { name, exact: true });
      await expect(panel).toHaveCount(1);
      await expect(panel).toHaveAccessibleName(name);
      const nestedCount = name === "Results" ? 1 : 0;
      await expect(panel.getByRole("tabpanel")).toHaveCount(nestedCount);
      await expect(page.getByRole("tabpanel")).toHaveCount(1 + nestedCount);
      if (name === "Results") {
        await expect(panel.getByRole("tabpanel")).toHaveAccessibleName("Test cases");
      }
    }
    await tablist.getByRole("tab", { name: "Problem" }).click();
    await expect(page.getByTestId("problem-title")).toBeVisible();
    await expect(page.locator(".monaco-editor")).toBeHidden();

    // The arrow keys move between the panel tabs.
    await tablist.getByRole("tab", { name: "Problem" }).focus();
    await page.keyboard.press("ArrowRight");
    const codeTab = tablist.getByRole("tab", { name: "Code" });
    await expect(codeTab).toBeFocused();
    await expect(codeTab).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("problem-title")).toBeHidden();

    const actionBar = page.getByTestId("solver-action-bar");
    for (const testId of ["run-code-button", "submit-code-button"]) {
      await expect(actionBar.getByTestId(testId)).toBeVisible();
      // Run and Submit only live in the bottom bar at this width.
      await expect(page.getByTestId(testId)).toHaveCount(1);
    }
    const bar = await actionBar.boundingBox();
    expect(bar).not.toBeNull();
    if (bar) expect(bar.y + bar.height).toBeGreaterThan(PHONE.height - 4);
    expect(await hasHorizontalOverflow(page)).toBe(false);

    // Wide screens get the side-by-side layout back.
    await page.setViewportSize(DESKTOP);
    await expect(tablist).toHaveCount(0);
    await expect(page.getByTestId("problem-title")).toBeVisible();
  });

  test("the room header keeps the logo, Share, partners and a menu with the rest", async ({
    browser,
    page,
  }) => {
    await page.setViewportSize(PHONE);
    const roomCode = await createRoom(page, { displayName: "Alice" });
    const bob = await browser.newPage();
    await joinRoom(bob, roomCode, "Bob");

    const header = page.getByTestId("room-header");
    await expect(header.getByRole("link", { name: "CodeShare" })).toBeVisible();
    await expect(header.getByRole("button", { name: `Share room ${roomCode}` })).toBeVisible();
    await expect(header.getByRole("img", { name: "Bob, online", exact: true })).toBeVisible();
    await expect(header.getByRole("img", { name: "Bob, online", exact: true })).toHaveAttribute(
      "title",
      "Bob, online",
    );
    await expect(header.getByText("Collaboration")).toHaveCount(0);
    await expect(header.getByTestId("help-button")).toHaveCount(0);
    await expect(header.getByTestId("leave-room-button")).toHaveCount(0);
    expect(await hasHorizontalOverflow(page)).toBe(false);

    await header.getByRole("button", { name: "Room menu" }).click();
    const menu = page.getByRole("menu", { name: "Room menu" });
    await expect(menu.getByRole("menuitem", { name: "Help" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Leave room" })).toBeVisible();

    await menu.getByRole("menuitem", { name: "Leave room" }).click();
    await expect(page.getByRole("dialog", { name: "Leave this room?" })).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("dialog", { name: "Leave this room?" })).toBeHidden();

    // The desktop header shows the controls inline again.
    await page.setViewportSize(DESKTOP);
    await expect(header.getByTestId("help-button")).toBeVisible();
    await expect(header.getByTestId("leave-room-button")).toBeVisible();
    await expect(header.getByRole("button", { name: "Room menu" })).toHaveCount(0);
    await bob.close();
  });

  test("the interview room header keeps the timer at phone width", async ({ browser, page }) => {
    await page.setViewportSize(PHONE);
    const roomCode = await createRoom(page, { displayName: "Ivy", mode: "interview" });
    const candidate = await browser.newPage();
    await joinRoom(candidate, roomCode, "Cara");

    // The first problem pick starts the interview timer.
    await goToProblems(page);
    await selectProblem(page, "two-sum");

    const header = page.getByTestId("room-header");
    await expect(header.getByRole("timer")).toBeVisible();
    await expect(
      header.getByRole("img", { name: "Cara, Candidate, online", exact: true }),
    ).toBeVisible();
    await expect(header.getByRole("button", { name: "Room menu" })).toBeVisible();
    expect(await hasHorizontalOverflow(page)).toBe(false);
    await candidate.close();
  });
});
