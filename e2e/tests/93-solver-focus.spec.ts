import { expect, test } from "@playwright/test";
import { createRoom, goToProblems, resetTestState } from "../support/app";

test("Enter on a problem moves focus to the top of the Solver", async ({ page, request }) => {
  await resetTestState(request);
  await createRoom(page, { displayName: "Alice" });
  await goToProblems(page);
  const row = page.getByTestId("problem-option-two-sum");
  await row.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("problem-title")).toBeVisible();
  await expect(page.locator("body")).not.toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
});
