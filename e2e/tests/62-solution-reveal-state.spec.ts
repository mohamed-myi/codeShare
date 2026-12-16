import { expect, type Page, test } from "@playwright/test";
import { arraysHashingProblems } from "../../packages/db/src/seeds/data/arrays-hashing.ts";
import {
  createRoom,
  goToProblems,
  goToSolver,
  joinRoom,
  resetTestState,
  selectProblem,
} from "../support/app";

// d02-solution-reveal-state: AC-M4b, AC-M4c, AC-L52a and AC-XD6 (R-13, R-22, R-25). The shown
// solution and the "Solution shown" button survive a reload of both pages, the notice goes to
// the candidate only, and a switch hides the solution again.

const TWO_SUM = arraysHashingProblems.find((fixture) => fixture.problem.slug === "two-sum");
if (!TWO_SUM?.problem.solution) {
  throw new Error("The two-sum seed must have a stored solution");
}
const TITLE: string = TWO_SUM.problem.title;
/** A line of the stored solution that the Solution section shows as text. */
const SOLUTION_LINE: string =
  TWO_SUM.problem.solution
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 8) ?? TWO_SUM.problem.solution.trim();
const NOTICE_TEXT = "The interviewer showed the solution";

async function reloadIntoSolver(page: Page, title: string = TITLE): Promise<void> {
  await page.reload();
  await expect(page.getByTestId("room-header")).toBeVisible();
  await goToSolver(page);
  await expect(page.getByTestId("problem-title")).toContainText(title);
}

test.describe("shown solution state (AC-M4b, AC-M4c, AC-L52a, AC-XD6)", () => {
  test.beforeEach(async ({ request }) => {
    await resetTestState(request);
  });

  test("the shown solution and Solution shown stay after both pages reload", async ({
    browser,
    page,
  }) => {
    const roomCode = await createRoom(page, { displayName: "Interviewer", mode: "interview" });
    const candidate = await browser.newPage();
    await joinRoom(candidate, roomCode, "Candidate");

    await goToProblems(page);
    await selectProblem(page, "two-sum");
    await goToSolver(candidate);
    await expect(candidate.getByTestId("problem-title")).toContainText(TITLE);

    const reveal = page.getByTestId("reveal-solution-button");
    await expect(reveal).toBeEnabled();
    await expect(reveal).toHaveText("Show solution");
    await reveal.click();
    await page.getByTestId("confirm-dialog").getByRole("button", { name: "Show solution" }).click();

    await expect(page.getByTestId("solution-panel")).toContainText(SOLUTION_LINE);
    await expect(page.getByRole("heading", { name: "Solution", exact: true })).toBeFocused();
    await expect(candidate.getByTestId("solution-panel")).toContainText(SOLUTION_LINE);
    // AC-XD6: the candidate gets the notice, the interviewer doesn't.
    await expect(candidate.getByText(NOTICE_TEXT)).toBeVisible();
    await expect(page.getByText(NOTICE_TEXT)).toHaveCount(0);
    // AC-L52a: the button is off and says so.
    await expect(reveal).toBeDisabled();
    await expect(reveal).toHaveText("Solution shown");

    await reloadIntoSolver(page);
    await reloadIntoSolver(candidate);

    await expect(page.getByTestId("solution-panel")).toContainText(SOLUTION_LINE);
    await expect(candidate.getByTestId("solution-panel")).toContainText(SOLUTION_LINE);
    await expect(page.getByTestId("reveal-solution-button")).toBeDisabled();
    await expect(page.getByTestId("reveal-solution-button")).toHaveText("Solution shown");
    // R-13: a reload makes no notice.
    await expect(page.getByText(NOTICE_TEXT)).toHaveCount(0);
    await expect(candidate.getByText(NOTICE_TEXT)).toHaveCount(0);
    await candidate.close();
  });

  test("a switch hides the shown solution for both people", async ({ browser, page }) => {
    const roomCode = await createRoom(page, { displayName: "Interviewer", mode: "interview" });
    const candidate = await browser.newPage();
    await joinRoom(candidate, roomCode, "Candidate");

    await goToProblems(page);
    await selectProblem(page, "two-sum");
    await goToSolver(page);
    await page.getByTestId("reveal-solution-button").click();
    await page.getByTestId("confirm-dialog").getByRole("button", { name: "Show solution" }).click();
    await goToSolver(candidate);
    await expect(candidate.getByTestId("solution-panel")).toContainText(SOLUTION_LINE);
    await expect(page.getByTestId("reveal-solution-button")).toHaveText("Solution shown");

    await goToProblems(page);
    await selectProblem(page, "valid-anagram", { confirmSwitch: true });
    await goToSolver(page);
    await expect(page.getByTestId("problem-title")).toContainText("Valid Anagram");

    await expect(page.getByTestId("solution-panel")).toHaveCount(0);
    await expect(page.getByTestId("reveal-solution-button")).toHaveText("Show solution");
    await expect(page.getByTestId("reveal-solution-button")).toBeEnabled();
    await goToSolver(candidate);
    await expect(candidate.getByTestId("solution-panel")).toHaveCount(0);

    await reloadIntoSolver(candidate, "Valid Anagram");
    await expect(candidate.getByTestId("solution-panel")).toHaveCount(0);
    await candidate.close();
  });
});
