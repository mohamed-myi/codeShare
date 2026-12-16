import { expect, type Page, test } from "@playwright/test";
import { createRoom, goToProblems, resetTestState, selectProblem } from "../support/app";

async function expectButtonsFit(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  const buttons = page.getByTestId("solver-page").locator("button:visible");
  expect(await buttons.count()).toBeGreaterThan(0);
  const clipped = await buttons.evaluateAll((nodes) =>
    nodes
      .filter((node) => node.getBoundingClientRect().height < node.scrollHeight)
      .map((node) => node.getAttribute("aria-label") || node.textContent),
  );
  expect(clipped).toEqual([]);
}

for (const mode of ["collaboration", "interview"] as const) {
  test(`Solver tabs and controls fit at phone, tablet and desktop widths in ${mode}`, async ({
    page,
    request,
  }) => {
    await resetTestState(request);
    await page.setViewportSize({ width: 375, height: 800 });
    await createRoom(page, { displayName: "Alice", mode });
    await goToProblems(page);
    await selectProblem(page, "two-sum");
    await expect(page.getByTestId("problem-title")).toBeVisible();
    await expectButtonsFit(page);

    const problem = page.getByTestId("solver-panel-tab-problem");
    await problem.focus();
    await page.keyboard.press("ArrowRight");
    const code = page.getByTestId("solver-panel-tab-code");
    await expect(code).toBeFocused();
    const ring = await code.evaluate((node) => {
      const style = getComputedStyle(node);
      return { width: parseFloat(style.outlineWidth), offset: parseFloat(style.outlineOffset) };
    });
    expect(ring.width).toBeGreaterThan(0);
    expect(ring.offset).toBeLessThanOrEqual(-ring.width);
    await expectButtonsFit(page);
    await page.getByTestId("solver-panel-tab-results").click();

    for (const width of [375, 768, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      const hasColumn = mode === "interview" && width >= 768;
      const column = page.getByTestId("interviewer-column");
      await expect(column).toHaveCount(hasColumn ? 1 : 0);
      for (const tab of hasColumn
        ? ["testcases", "results"]
        : ["testcases", "results", "interviewer"]) {
        await page.getByTestId(`results-tab-${tab}`).click();
        await expectButtonsFit(page);
      }
      const start = page.getByTestId("interviewer-enable-button");
      await expect(start).toBeVisible();
      if (hasColumn) {
        const box = await column.boundingBox();
        expect(box?.width).toBeGreaterThanOrEqual(240);
        const geometry = await start.evaluate((button) => {
          const scroller = button
            .closest('[data-testid="interviewer-column"]')
            ?.querySelector("div");
          if (!scroller) throw new Error("Missing chat area");
          return {
            overflow: getComputedStyle(scroller).overflowY,
            overflows: scroller.scrollHeight > scroller.clientHeight,
            buttonHeight: button.getBoundingClientRect().height,
            contentHeight: button.scrollHeight,
          };
        });
        expect(geometry.buttonHeight).toBeGreaterThanOrEqual(geometry.contentHeight);
        if (width === 768) expect(geometry.overflows).toBe(true);
        expect(geometry.overflow).toBe("auto");
        await start.scrollIntoViewIfNeeded();
        await expect(start).toBeInViewport({ ratio: 1 });
      }
    }
  });
}
