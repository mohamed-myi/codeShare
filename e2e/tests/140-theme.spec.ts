import { expect, type Page, test } from "@playwright/test";
import { palette } from "../../apps/client/src/__tests__/fixtures/themeTokens";
import {
  createRoom,
  joinRoom,
  openThemedPage,
  resetTestState,
  selectProblem,
  type Theme,
} from "../support/app";
import { checkColor, expectColor } from "../support/colors";

async function checkRoot(page: Page, theme: Theme) {
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  await expect(page.locator("meta[name='theme-color']")).toHaveAttribute(
    "content",
    palette["bg-primary"][theme],
  );
}
async function checkSurface(page: Page, theme: Theme) {
  await checkRoot(page, theme);
  await expect(page.locator("html")).toHaveCSS("color-scheme", theme);
  await expectColor(page.locator("body"), "background-color", palette["bg-primary"][theme]);
  await expectColor(page.locator("body"), "color", palette["text-primary"][theme]);
}
for (const device of ["light", "dark"] as const) {
  for (const stored of [undefined, device === "dark" ? "light" : "dark"] as const) {
    test(`first paint on ${device} device with choice ${stored}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: device });
      if (stored)
        await page.addInitScript((value) => localStorage.setItem("codeshare:theme", value), stored);
      const theme = stored ?? device;
      let release = () => {};
      const ready = new Promise<void>((resolve) => {
        release = resolve;
      });
      // Hold either Vite's development entry or its hashed preview build.
      const entry = /(?:\/src\/main\.tsx|\/assets\/index-[^/]+\.js)$/;
      const requested = page.waitForRequest(entry);
      await page.route(entry, async (route) => {
        await ready;
        await route.continue();
      });
      await page.goto("/", { waitUntil: "commit" });
      try {
        await requested;
        await checkRoot(page, theme);
        await expect(page.locator("#root")).toBeEmpty();
      } finally {
        release();
      }
      await expect(page.getByTestId("home-page")).toBeVisible();
      await checkSurface(page, theme);
      const values = await page.evaluate((names) => {
        const css = getComputedStyle(document.documentElement);
        return names.map((name) => css.getPropertyValue(`--color-${name}`));
      }, Object.keys(palette));
      for (const [i, pair] of Object.values(palette).entries()) checkColor(values[i], pair[theme]);
    });
  }
}

test("storage failures do not prevent device themes or in-memory choices", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (msg) => {
    if (["error", "warning"].includes(msg.type())) errors.push(msg.text());
  });
  await page.addInitScript(() =>
    Object.defineProperty(window, "localStorage", {
      get() {
        throw Error("denied");
      },
    }),
  );
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");
  await expect(page.getByTestId("home-page")).toBeVisible();
  await checkSurface(page, "light");
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(errors).toEqual([]);
});

for (const stored of [false, true])
  test(`device switch, stored choice ${stored}`, async ({ browser, request }) => {
    await resetTestState(request);
    const page = stored ? await openThemedPage(browser, "dark") : await browser.newPage();
    try {
      await page.goto("/");
      await expect(page.getByTestId("home-page")).toBeVisible();
      const change = async () => {
        await checkSurface(page, "dark");
        await page.emulateMedia({ colorScheme: "light" });
        await checkSurface(page, stored ? "dark" : "light");
        await page.emulateMedia({ colorScheme: "dark" });
        await checkSurface(page, "dark");
      };
      await change();
      await createRoom(page, { displayName: "Alice" });
      await change();
      await selectProblem(page, "two-sum");
      await change();
    } finally {
      await page.close();
    }
  });

for (const theme of ["light", "dark"] as const)
  test(`controls and dialogs in ${theme}`, async ({ browser, request }) => {
    await resetTestState(request);
    const page = await openThemedPage(browser, theme);
    const other = await openThemedPage(browser, theme);
    try {
      const primary = palette["bg-primary"][theme];
      const accent = palette.accent[theme];
      await page.goto("/");
      const input = page.getByLabel("Display name");
      await input.hover();
      await input.evaluate((el) => el.blur());
      if (theme === "dark") {
        await expectColor(input, "border-bottom-color", "rgba(255,255,255,0.18)");
        await input.focus();
        await expectColor(input, "border-bottom-color", "rgba(255,255,255,0.32)");
      }
      const filled = async (id: string) => {
        await expectColor(page.getByTestId(id), "color", primary);
        await expectColor(page.getByTestId(id), "background-color", accent);
      };
      for (const width of [375, 1280]) {
        await page.setViewportSize({ width, height: 800 });
        await checkSurface(page, theme);
        await filled("create-room-button");
      }
      const room = await createRoom(page, { displayName: "Alice" });
      await joinRoom(other, room, "Bob");
      await expectColor(
        page
          .getByTestId("notice-stack")
          .getByText(/Bob joined/)
          .locator(".."),
        "background-color",
        palette["bg-secondary"][theme],
      );
      await selectProblem(page, "two-sum");
      for (const width of [1280, 375]) {
        await page.setViewportSize({ width, height: 800 });
        await checkSurface(page, theme);
        await filled("submit-code-button");
        if (width === 375) {
          await page.getByTestId("header-menu-button").click();
          const menu = page.locator(".ui-select-menu");
          await expectColor(menu, "background-color", palette["bg-secondary"][theme]);
          const shadow = await menu.evaluate((el) => getComputedStyle(el).boxShadow);
          checkColor(shadow.match(/rgba?\([^)]+\)/)?.[0] ?? "", palette.shadow[theme]);
        }
        await page.getByTestId("leave-room-button").click();
        await expectColor(page.locator(".ui-overlay"), "background-color", palette.overlay[theme]);
        await expectColor(
          page.getByTestId("confirm-dialog"),
          "background-color",
          theme === "dark" ? "rgba(9,9,11,0.96)" : "rgba(255,255,255,0.96)",
        );
        await page.keyboard.press("Escape");
      }
    } finally {
      await other.close();
      await page.close();
    }
  });
