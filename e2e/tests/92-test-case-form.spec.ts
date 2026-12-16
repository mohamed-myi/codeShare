import { expect, type Page, test } from "@playwright/test";
import { createRoom, goToProblems, resetTestState, selectProblem } from "../support/app";

// Browser checks for longrun live-test-fixes task e03-test-case-draft.
// AC-M7a: Ctrl+Enter or Ctrl+Shift+Enter (this browser runs on Linux) in a field of the Add Test
// Case form does nothing: no run, submit or add is sent, the values stay and the Test Cases tab
// stays selected. Only a real browser shows whether a modified Enter submits the form.
// AC-L44d: focus stays in that field. Plain Enter still adds the case.

const SENT_EVENTS = ["code:run", "code:submit", "testcase:add"] as const;

/** Records the Socket.IO events this page sends. Register it before the room opens. */
function recordSentEvents(page: Page): string[] {
  const sent: string[] = [];
  page.on("websocket", (ws) => {
    ws.on("framesent", ({ payload }) => {
      const text = typeof payload === "string" ? payload : payload.toString("utf8");
      const match = /^\d+\["([^"]+)"/.exec(text);
      if (match?.[1]) sent.push(match[1]);
    });
  });
  return sent;
}

function countSent(sent: string[], event: string): number {
  return sent.filter((name) => name === event).length;
}

async function openForm(page: Page): Promise<void> {
  await createRoom(page, { displayName: "Alice" });
  await goToProblems(page);
  await selectProblem(page, "two-sum");
  await page.getByTestId("results-tab-testcases").click();
  await expect(page.getByTestId("custom-testcase-form")).toBeVisible();
}

test.describe("Add Test Case form keys (AC-M7a, AC-L44d)", () => {
  test.beforeEach(async ({ request }) => {
    await resetTestState(request);
  });

  for (const [label, keys] of [
    ["Ctrl+Enter", "Control+Enter"],
    ["Ctrl+Shift+Enter", "Control+Shift+Enter"],
  ] as const) {
    test(`${label} in a field sends nothing and keeps the values, the tab and focus`, async ({
      page,
    }) => {
      const sent = recordSentEvents(page);
      await openForm(page);

      const nums = page.getByTestId("custom-input-nums");
      await nums.fill("[1,2]");
      await page.getByTestId("custom-input-target").fill("3");
      await page.getByTestId("custom-expected-output").fill("[0,1]");
      await nums.focus();

      await page.keyboard.press(keys);
      // Gives a send, a form submit or a tab switch time to happen before checking it didn't.
      await page.waitForTimeout(500);

      for (const event of SENT_EVENTS) expect(countSent(sent, event)).toBe(0);
      await expect(page.getByTestId("results-tab-testcases")).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(nums).toHaveValue("[1,2]");
      await expect(page.getByTestId("custom-input-target")).toHaveValue("3");
      await expect(page.getByTestId("custom-expected-output")).toHaveValue("[0,1]");
      await expect(page.getByText("Custom Test Cases")).toHaveCount(0);
      await expect(nums).toBeFocused();
    });
  }

  test("plain Enter in a field still adds the case", async ({ page }) => {
    const sent = recordSentEvents(page);
    await openForm(page);

    await page.getByTestId("custom-input-nums").fill("[1,2]");
    await page.getByTestId("custom-input-target").fill("3");
    const expected = page.getByTestId("custom-expected-output");
    await expected.fill("[0,1]");
    await expected.press("Enter");

    await expect(page.getByText("Custom Test Cases")).toBeVisible();
    expect(countSent(sent, "testcase:add")).toBe(1);
    expect(countSent(sent, "code:run")).toBe(0);
  });
});
