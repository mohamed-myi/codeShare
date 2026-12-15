import { expect, test } from "@playwright/test";
import {
  createRoom,
  goToProblems,
  readEditorCode,
  resetTestState,
  selectProblem,
  setEditorCode,
  setStubScenario,
} from "../support/app";

// AC-L39b (longrun live-test-fixes, task c06-hint-status-line): at 1280 by 800 the
// top of the problem description stays at the same position when a run starts and
// when it ends. The Judge0 stub answers after a delay so the running state is seen.

const DESKTOP = { width: 1280, height: 800 };

test.describe("Problem text during a run", () => {
  test.use({ viewport: DESKTOP });

  test.beforeEach(async ({ request }) => {
    await resetTestState(request);
  });

  for (const width of [1280, 820])
    test(`the problem description does not move when a run starts or ends at ${width}px`, async ({
      page,
      request,
    }) => {
      await page.setViewportSize({ ...DESKTOP, width });
      await createRoom(page, { displayName: "Alice" });
      await goToProblems(page);
      await selectProblem(page, "two-sum");
      await expect(page.getByTestId("code-editor").locator(".monaco-editor")).toBeVisible();
      await expect.poll(() => readEditorCode(page)).toContain("def twoSum");
      await setEditorCode(
        page,
        "class Solution:\n    def twoSum(self, nums, target):\n        # codeshare-stub:pass-all\n        return [0, 1]\n",
      );
      await setStubScenario(request, { judge0: { delayMs: 2_000 } });

      const panel = page.getByTestId("problem-panel");
      await expect(panel).toBeVisible();
      await expect(panel.getByTestId("request-hint-button")).toBeVisible();
      const description = panel.getByText(/You may assume that each input would have exactly one/);
      await expect(description).toBeVisible();

      const topBefore = (await description.boundingBox())?.y;
      expect(topBefore).toBeDefined();

      await page.getByTestId("run-code-button").click();
      await expect(page.getByTestId("execution-running-state")).toBeVisible();
      await expect(
        panel.getByText(/Finish the current execution before requesting a hint/),
      ).toBeVisible();
      const topDuring = (await description.boundingBox())?.y;

      await expect(page.getByTestId("results-panel")).toContainText("3/3 passed");
      await expect(page.getByTestId("execution-running-state")).toBeHidden();
      await expect(
        panel.getByText(/Finish the current execution before requesting a hint/),
      ).toHaveCount(0);
      const topAfter = (await description.boundingBox())?.y;

      expect(topDuring).toBe(topBefore);
      expect(topAfter).toBe(topBefore);
    });
});
