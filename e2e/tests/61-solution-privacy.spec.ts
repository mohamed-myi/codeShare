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

// d01-solution-privacy: AC-XD1e (R-21, R-25). A recorder of every WebSocket frame and HTTP
// response body on both pages finds no copy of the picked problem's stored solution until the
// interviewer confirms Show solution, and never in a Collaboration room.

const TWO_SUM = arraysHashingProblems.find((fixture) => fixture.problem.slug === "two-sum");
if (!TWO_SUM?.problem.solution) {
  throw new Error("The two-sum seed must have a stored solution");
}
const SOLUTION: string = TWO_SUM.problem.solution;
const TITLE: string = TWO_SUM.problem.title;
/** The solution as it appears JSON-encoded inside a frame or a body. */
const ENCODED_SOLUTION = JSON.stringify(SOLUTION).slice(1, -1);

interface Recorder {
  /** Every place the solution was seen so far, after pending bodies are read. */
  hits(): Promise<string[]>;
  /** Forgets what was seen, for the part after the reveal. */
  stop(): void;
}

function recordSolutionCopies(page: Page, label: string): Recorder {
  const found: string[] = [];
  const pending: Promise<void>[] = [];
  let recording = true;

  const check = (where: string, text: string) => {
    if (recording && (text.includes(ENCODED_SOLUTION) || text.includes(SOLUTION))) {
      found.push(`${label}: ${where}`);
    }
  };

  page.on("websocket", (socket) => {
    socket.on("framereceived", (frame) => {
      const payload =
        typeof frame.payload === "string" ? frame.payload : frame.payload.toString("utf8");
      check(`frame on ${socket.url()}`, payload);
    });
  });
  // Read a body only once its request finished loading. A reload cuts off the responses still
  // loading (the dev server's editor scripts), and body() on those never settles, which hung
  // hits() until the test timed out. A cut-off body never reaches the app.
  page.on("requestfinished", (request) => {
    pending.push(
      request
        .response()
        .then((response) => response?.body())
        .then((body) => {
          if (body) check(`response ${request.url()}`, body.toString("utf8"));
        })
        // A redirect or a body dropped by a reload has nothing to read.
        .catch(() => undefined),
    );
  });

  return {
    async hits() {
      await Promise.all(pending);
      return [...found];
    },
    stop() {
      recording = false;
    },
  };
}

async function reloadIntoSolver(page: Page): Promise<void> {
  await page.reload();
  await expect(page.getByTestId("room-header")).toBeVisible();
  await goToSolver(page);
  await expect(page.getByTestId("problem-title")).toContainText(TITLE);
}

test.describe("solution privacy (AC-XD1e)", () => {
  test.beforeEach(async ({ request }) => {
    await resetTestState(request);
  });

  test("an interview room sends no copy of the solution until it is shown", async ({
    browser,
    page,
  }) => {
    const interviewerRecorder = recordSolutionCopies(page, "interviewer");
    const roomCode = await createRoom(page, { displayName: "Interviewer", mode: "interview" });
    const candidate = await browser.newPage();
    const candidateRecorder = recordSolutionCopies(candidate, "candidate");
    await joinRoom(candidate, roomCode, "Candidate");

    await goToProblems(page);
    await selectProblem(page, "two-sum");
    await expect(page.getByTestId("reveal-solution-button")).toBeEnabled();
    await goToSolver(candidate);
    await expect(candidate.getByTestId("problem-title")).toContainText(TITLE);

    await reloadIntoSolver(page);
    await reloadIntoSolver(candidate);
    // The interviewer's button still reads hasSolution after a reload.
    await expect(page.getByTestId("reveal-solution-button")).toBeEnabled();

    expect(await interviewerRecorder.hits()).toEqual([]);
    expect(await candidateRecorder.hits()).toEqual([]);
    await expect(page.getByTestId("solution-panel")).toHaveCount(0);
    await expect(candidate.getByTestId("solution-panel")).toHaveCount(0);

    interviewerRecorder.stop();
    candidateRecorder.stop();
    await page.getByTestId("reveal-solution-button").click();
    await page.getByTestId("confirm-dialog").getByRole("button", { name: "Show solution" }).click();

    await expect(page.getByTestId("solution-panel")).toContainText(SOLUTION);
    await goToSolver(candidate);
    await expect(candidate.getByTestId("solution-panel")).toContainText(SOLUTION);
    await candidate.close();
  });

  test("a Collaboration room never sends the solution, through a pick and a reload", async ({
    browser,
    page,
  }) => {
    const aliceRecorder = recordSolutionCopies(page, "alice");
    const roomCode = await createRoom(page, { displayName: "Alice" });
    const bob = await browser.newPage();
    const bobRecorder = recordSolutionCopies(bob, "bob");
    await joinRoom(bob, roomCode, "Bob");

    await goToProblems(page);
    await selectProblem(page, "two-sum");
    await goToSolver(bob);
    await expect(bob.getByTestId("problem-title")).toContainText(TITLE);

    await reloadIntoSolver(page);
    await reloadIntoSolver(bob);

    await expect(page.getByTestId("reveal-solution-button")).toHaveCount(0);
    await expect(bob.getByTestId("reveal-solution-button")).toHaveCount(0);
    expect(await aliceRecorder.hits()).toEqual([]);
    expect(await bobRecorder.hits()).toEqual([]);
    await bob.close();
  });
});
