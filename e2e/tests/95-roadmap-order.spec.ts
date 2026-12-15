import { expect, test } from "@playwright/test";
import { createRoom, resetTestState } from "../support/app";

test("seeded problems start in NeetCode order and retain their numbers under search", async ({
  page,
  request,
}) => {
  await resetTestState(request);
  await createRoom(page, { displayName: "Alice" });
  const rows = page.getByTestId(/^problem-option-/);
  for (const [index, slug] of ["contains-duplicate", "valid-anagram", "two-sum"].entries()) {
    await expect(rows.nth(index)).toHaveAttribute("data-testid", `problem-option-${slug}`);
    await expect(rows.nth(index).getByText(String(index + 1), { exact: true })).toBeVisible();
  }
  await page.getByLabel("Search problems").fill("Two Sum");
  await expect(rows).toHaveCount(2);
  await expect(rows.first().getByText("3", { exact: true })).toBeVisible();
  await expect(rows.first()).toHaveAttribute("data-testid", "problem-option-two-sum");
});
