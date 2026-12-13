import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  createRoom,
  goToProblems,
  goToSolver,
  joinRoom,
  resetTestState,
  selectProblem,
} from "../support/app";

// Acceptance test for longrun live-test-fixes task f03-ai-panel-controls, in a real browser with
// the real CSS (R-17, R-25).
// AC-M20e: at 768 px and 375 px wide, the AI panel header's phase label and buttons stay inside
// the panel and don't overlap. They wrap to a second row when they don't fit.
// The AI interviewer runs against the e2e stub (OPENAI_API_URL), so it can be turned on here.

const DESKTOP = { width: 1024, height: 800 };
const HEIGHT = 800;
/** Room for subpixel rounding. */
const TOLERANCE_PX = 1;
const PHASE_LABEL = /^(Discussing approach|Coding|Interview complete)$/;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (!box) throw new Error("The element has no box");
  return box;
}

function inside(inner: Box, outer: Box): boolean {
  return (
    inner.x >= outer.x - TOLERANCE_PX &&
    inner.y >= outer.y - TOLERANCE_PX &&
    inner.x + inner.width <= outer.x + outer.width + TOLERANCE_PX &&
    inner.y + inner.height <= outer.y + outer.height + TOLERANCE_PX
  );
}

function overlap(a: Box, b: Box): boolean {
  return (
    a.x + TOLERANCE_PX < b.x + b.width &&
    b.x + TOLERANCE_PX < a.x + a.width &&
    a.y + TOLERANCE_PX < b.y + b.height &&
    b.y + TOLERANCE_PX < a.y + a.height
  );
}

/** The interviewer turns the AI interviewer on through the Start confirm. */
async function startAiInterviewer(page: Page): Promise<void> {
  const column = page.getByTestId("interviewer-column");
  await column.getByRole("button", { name: "Start AI interview" }).click();
  const dialog = page.getByRole("dialog", { name: "Start the AI interviewer?" });
  await dialog.getByRole("button", { name: "Start" }).click();
  await expect(page.getByTestId("interviewer-panel")).toBeVisible({ timeout: 15_000 });
}

/** The phase label and every button in the AI panel header. */
async function headerItems(page: Page): Promise<{ name: string; locator: Locator }[]> {
  const panel = page.getByTestId("interviewer-panel");
  const label = panel.getByText(PHASE_LABEL);
  await expect(label).toBeVisible();
  const turnOff = panel.getByRole("button", { name: "Turn off AI interviewer" });
  const end = panel.getByRole("button", { name: "End interview" });
  await expect(turnOff).toBeVisible();
  await expect(end).toBeVisible();
  return [
    { name: "phase label", locator: label },
    { name: "Turn off AI interviewer", locator: turnOff },
    { name: "End interview", locator: end },
  ];
}

async function expectHeaderFits(page: Page): Promise<void> {
  const panel = page.getByTestId("interviewer-panel");
  const panelBox = await boxOf(panel);
  const items = await headerItems(page);
  const boxes = await Promise.all(items.map(async (item) => boxOf(item.locator)));

  boxes.forEach((box, index) => {
    expect(
      inside(box, panelBox),
      `${items[index]?.name} is inside the AI panel: ${JSON.stringify({ box, panelBox })}`,
    ).toBe(true);
  });
  for (let a = 0; a < boxes.length; a += 1) {
    for (let b = a + 1; b < boxes.length; b += 1) {
      expect(
        overlap(boxes[a] as Box, boxes[b] as Box),
        `${items[a]?.name} and ${items[b]?.name} don't overlap`,
      ).toBe(false);
    }
  }

  // Each button is the element at its own center, so nothing covers or clips it.
  for (const item of items.slice(1)) {
    const isOnTop = await item.locator.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      return hit !== null && (hit === element || element.contains(hit));
    });
    expect(isOnTop, `${item.name} is the element at its center`).toBe(true);
  }

  // The header row wraps rather than overflowing: the nearest box that holds the label and
  // the buttons doesn't scroll sideways or clip its content.
  const label = items[0]?.locator as Locator;
  const turnOffHandle = await (items[1]?.locator as Locator).elementHandle();
  const headerOverflow = await label.evaluate((labelElement, turnOff) => {
    let header: HTMLElement | null = labelElement.parentElement;
    while (header && turnOff && !header.contains(turnOff)) header = header.parentElement;
    if (!header) return null;
    return { scrollWidth: header.scrollWidth, clientWidth: header.clientWidth };
  }, turnOffHandle);
  expect(headerOverflow).not.toBeNull();
  expect(headerOverflow?.scrollWidth ?? 0).toBeLessThanOrEqual(
    (headerOverflow?.clientWidth ?? 0) + TOLERANCE_PX,
  );

  const pageScroll = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(pageScroll.scrollWidth).toBeLessThanOrEqual(pageScroll.clientWidth);
}

test.describe("AC-M20e: the AI panel header at 768 px and 375 px", () => {
  test.beforeEach(async ({ request }) => {
    await resetTestState(request);
  });

  test("keeps the phase label and the buttons inside the panel without overlap", async ({
    browser,
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    const roomCode = await createRoom(page, { displayName: "Interviewer", mode: "interview" });
    const candidate = await browser.newPage();
    await joinRoom(candidate, roomCode, "Candidate");

    await goToProblems(page);
    await selectProblem(page, "two-sum");
    await goToSolver(page);
    await startAiInterviewer(page);

    // 768 px: the chat has its own column next to the results.
    await page.setViewportSize({ width: 768, height: HEIGHT });
    await expect(page.getByTestId("interviewer-column")).toBeVisible();
    await expectHeaderFits(page);

    // 375 px: the chat is behind the phone bar's "AI interviewer" button.
    await page.setViewportSize({ width: 375, height: HEIGHT });
    await page.getByTestId("open-interviewer-button").click();
    await expectHeaderFits(page);

    await candidate.close();
  });
});
