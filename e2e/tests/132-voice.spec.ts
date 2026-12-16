import { expect, test } from "@playwright/test";
import {
  createRoom,
  goToProblems,
  readEditorCode,
  resetTestState,
  selectProblem,
  setEditorCode,
} from "../support/app";

test("solo voice trial follows real editor changes and exports only timings", async ({
  page,
  request,
}) => {
  await resetTestState(request);
  await createRoom(page, { displayName: "Alice" });
  await goToProblems(page);
  await selectProblem(page, "two-sum");
  await expect.poll(() => readEditorCode(page)).toContain("def twoSum");
  const lab = page.getByRole("region", { name: "Voice comparison" });
  await expect(lab).toHaveCount(0);
  await page.goto(`${page.url()}?voiceLab=1`);
  await expect.poll(() => readEditorCode(page)).toContain("def twoSum");
  await lab.getByText("Start voice trial").click();
  await expect(lab).toContainText("What approach");
  await setEditorCode(
    page,
    "class Solution:\n    def twoSum(self, nums, target):\n        # codeshare-stub:pass-all\n        return [0, 1]\n",
  );
  await expect(lab).toContainText(/Revision [1-9]/);
  await page.getByTestId("run-code-button").click();
  await expect(lab).toContainText("latest run");
  await lab.getByText("Stop", { exact: true }).click();
  const data = decodeURIComponent(
    (await lab.getByText("Export timings").getAttribute("href")) ?? "",
  );
  expect(data).toContain('"kind":"run"');
  expect(data).not.toContain("twoSum");
  expect(data).not.toContain("latest run");
});
