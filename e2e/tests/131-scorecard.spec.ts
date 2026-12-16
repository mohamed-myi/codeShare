import { expect, test } from "@playwright/test";
import {
  createRoom,
  goToProblems,
  resetTestState,
  selectProblem,
  setStubScenario,
} from "../support/app";

for (const summary of ["short", "long"] as const) {
  test(`a ${summary} scorecard summary offers expansion only if clipped`, async ({
    page,
    request,
  }) => {
    await resetTestState(request);
    await setStubScenario(request, { openai: { summary } });
    await page.setViewportSize({ width: 1280, height: 800 });
    await createRoom(page, { displayName: "Ivy", mode: "interview" });
    await goToProblems(page);
    await selectProblem(page, "two-sum");
    await expect(page.getByTestId("solver-page")).toBeVisible();
    await page.getByTestId("interviewer-enable-button").click();
    await page.getByRole("dialog").getByRole("button", { name: "Start" }).click();
    const panel = page.getByTestId("interviewer-panel");
    await expect(panel.getByText(/Hi, I'll be your interviewer/)).toBeVisible();
    await panel.getByRole("button", { name: "End interview" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "End interview" }).click();

    const card = page.getByTestId("scorecard-modal");
    await expect(card).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const text = card.getByTestId("scorecard-summary");
    const toggle = card.getByRole("button", { name: "Show full summary" });
    for (const width of [1280, 375]) {
      await page.setViewportSize({ width, height: 800 });
      const clipped = await text.evaluate((el) => el.scrollHeight > el.clientHeight);
      expect(clipped).toBe(summary === "long");
      if (!clipped) {
        await expect(toggle).toHaveCount(0);
      } else {
        await toggle.click();
        await expect
          .poll(() => text.evaluate((el) => el.scrollHeight === el.clientHeight))
          .toBe(true);
        await card.getByRole("button", { name: "Show less" }).click();
        await expect(toggle).toBeVisible();
      }
    }
    await card.getByRole("button", { name: "Done" }).click();
    await expect(page.getByRole("main")).toBeFocused();
  });
}
