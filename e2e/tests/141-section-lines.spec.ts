import { expect, type Locator, type Page, test } from "@playwright/test";
import { palette } from "../../apps/client/src/__tests__/fixtures/themeTokens";
import { createRoom, openThemedPage, resetTestState, selectProblem } from "../support/app";
import { checkColor, expectColor } from "../support/colors";

for (const theme of ["light", "dark"] as const) {
  const section = palette["border-section"][theme];
  const inner = palette["border-subtle"][theme];
  async function line(el: Locator, edge = "bottom", color: string = section) {
    await expect(el).toHaveCSS(`border-${edge}-width`, "1px");
    await expect(el).toHaveCSS(`border-${edge}-style`, "solid");
    await expectColor(el, `border-${edge}-color`, color);
  }
  async function surface(page: Page, width: number) {
    await page.setViewportSize({ width, height: 800 });
    await expectColor(page.locator("body"), "background-color", palette["bg-primary"][theme]);
    await expectColor(page.locator("body"), "color", palette["text-primary"][theme]);
  }
  async function handle(page: Page, panel: string, dimension: "width" | "height") {
    const separator = page.getByRole("separator", { name: `Resize ${panel} panel` });
    await expect(separator).toBeVisible();
    const inspect = async (color: string) => {
      const style = await separator.evaluate((el, dimension) => {
        const css = getComputedStyle(el, "::before");
        return { size: css[dimension], opacity: css.opacity, color: css.backgroundColor };
      }, dimension);
      expect(style.size).toBe("1px");
      expect(style.opacity).toBe("1");
      checkColor(style.color, color);
    };
    await inspect(section);
    await page.keyboard.press("Tab");
    await separator.focus();
    await expect(separator).toBeFocused();
    await inspect(theme === "dark" ? "rgba(255,255,255,0.96)" : "rgba(9,9,11,0.96)");
  }
  for (const mode of ["collaboration", "interview"] as const)
    test(`${mode} section boundaries in ${theme}`, async ({ browser, request }) => {
      await resetTestState(request);
      const page = await openThemedPage(browser, theme);
      try {
        await createRoom(page, { displayName: "Alice", mode });
        const header = page.getByTestId("room-header");
        for (const width of [1280, 375]) {
          await surface(page, width);
          await line(header);
          await line(page.getByTestId("waiting-banner"));
          await line(page.getByTestId("problems-filter-bar"));
          if (width === 375)
            await line(page.getByTestId("problems-phone-filters"), "bottom", inner);
          await line(
            page.locator('[data-testid^="problem-option-"]:not(:last-child)').first(),
            "bottom",
            inner,
          );
        }
        await selectProblem(page, "two-sum");
        await expect(page.getByTestId("solver-page")).toBeVisible();
        await surface(page, 375);
        await line(header);
        await line(page.getByRole("tablist", { name: "Solver panels" }));
        await line(page.getByTestId("solver-action-bar"), "top");
        await surface(page, 1280);
        await line(header);
        await line(page.getByTestId("editor-command-bar"), "bottom", inner);
        await line(page.getByRole("tablist", { name: "Results panel" }), "bottom", inner);
        if (mode === "interview") await line(page.getByTestId("interviewer-column"), "left");
        await page.mouse.move(0, 0);
        await handle(page, "problem", "width");
        await handle(page, "results", "height");
      } finally {
        await page.close();
      }
    });

  test(`public pages and join forms in ${theme}`, async ({ browser }) => {
    const page = await openThemedPage(browser, theme);
    try {
      await page.goto("/");
      for (const width of [1280, 375]) {
        await surface(page, width);
        await line(
          page
            .locator("span")
            .filter({ hasText: /^CodeShare$/ })
            .first()
            .locator(".."),
        );
      }
      for (const route of ["/status", "/terms", "/privacy", "/unknown"]) {
        await page.goto(route);
        await expect(page.locator("main")).toBeVisible();
        for (const width of [1280, 375]) {
          await surface(page, width);
          if (route !== "/unknown") await line(page.locator("footer ul"), "top");
        }
      }
      const room = "/room/abc-def";
      const url = "**/api/rooms/*";
      await page.route(url, (r) =>
        r.fulfill({ json: { exists: true, userCount: 1, maxUsers: 2, mode: "collaboration" } }),
      );
      await page.goto(room);
      for (const width of [1280, 375]) {
        await surface(page, width);
        await line(
          page.locator("section").filter({ has: page.getByTestId("join-room-button") }),
          width === 375 ? "top" : "left",
        );
      }
      for (const scenario of ["missing", "offline", "full"]) {
        await page.unroute(url);
        if (scenario === "offline") await page.route(url, (r) => r.abort());
        if (scenario === "full")
          await page.route(url, (r) =>
            r.fulfill({ json: { exists: true, userCount: 2, maxUsers: 2, mode: "collaboration" } }),
          );
        await page.goto(room);
        await line(page.getByRole("heading", { level: 1 }).locator(".."), "top");
      }
      await page.route("**/api/access/session", (r) =>
        r.fulfill({ json: { authenticated: false } }),
      );
      await page.goto("/");
      await expect(page.getByLabel("Invite code")).toBeVisible();
      for (const width of [1280, 375]) {
        await surface(page, width);
        await line(page.locator("main .border-b").first());
      }
    } finally {
      await page.close();
    }
  });
}
