import { expect, type Locator, type Page, test } from "@playwright/test";
import { arraysHashingProblems } from "../../packages/db/src/seeds/data/arrays-hashing.ts";
import {
  createRoom,
  goToProblems,
  goToSolver,
  joinRoom,
  resetTestState,
  selectProblem,
} from "../support/app";

// d03-hint-history (longrun live-test-fixes): AC-M9a, AC-M9c and AC-M3b (R-13, R-17, R-22,
// R-25). At 375 px a stored hint brings the requester from the Code tab to the Problem tab.
// The hint is announced once, with its label, from a polite live region that was mounted
// before the text arrived and has no hidden ancestor while the Code tab shows. A reload of
// both pages keeps both numbered hints and announces nothing.

const PHONE = { width: 375, height: 740 };
const DESKTOP = { width: 1280, height: 800 };

const GROUP_ANAGRAMS = arraysHashingProblems.find(
  (fixture) => fixture.problem.slug === "group-anagrams",
);
const STORED_HINTS = (GROUP_ANAGRAMS?.hints ?? [])
  .slice()
  .sort((a, b) => a.orderIndex - b.orderIndex)
  .map((hint) => hint.hintText);
if (STORED_HINTS.length < 2) {
  throw new Error("The group-anagrams seed must have 2 stored hints");
}
const [HINT_1, HINT_2] = STORED_HINTS as [string, string];
// The rendered hint turns backticks into code, so match a plain part of each hint.
const HINT_1_PART = "sorted versions are equal";
const HINT_2_PART = "Use a hash map with the sorted string as the key";

interface AnnouncementRecord {
  text: string;
  isPolite: boolean;
  isHidden: boolean;
  wasMountedBefore: boolean;
}

declare global {
  interface Window {
    __hintAnnouncements?: AnnouncementRecord[];
  }
}

/**
 * Records every live region that comes to contain `part`, with whether it's polite, hidden
 * from assistive technology at that moment, and mounted before the recorder started.
 */
async function recordAnnouncements(page: Page, part: string): Promise<void> {
  await page.evaluate((needle) => {
    const selector =
      '[aria-live="polite"], [aria-live="assertive"], [role="status"], [role="alert"], [role="log"]';
    const isLive = (element: Element) => element.getAttribute("aria-live") !== "off";
    const before = new Set(Array.from(document.querySelectorAll(selector)).filter(isLive));
    const seen = new Set<Element>();
    const records: AnnouncementRecord[] = [];
    window.__hintAnnouncements = records;

    const isHidden = (element: Element): boolean => {
      for (let node: Element | null = element; node; node = node.parentElement) {
        if (node instanceof HTMLElement && node.hidden) return true;
        if (node.getAttribute("aria-hidden") === "true") return true;
        const style = getComputedStyle(node);
        if (style.display === "none" || style.visibility === "hidden") return true;
      }
      return false;
    };
    const isPolite = (element: Element): boolean => {
      const live = element.getAttribute("aria-live");
      if (live) return live === "polite";
      const role = element.getAttribute("role");
      return role === "status" || role === "log";
    };

    const scan = () => {
      for (const region of Array.from(document.querySelectorAll(selector)).filter(isLive)) {
        if (seen.has(region)) continue;
        const text = region.textContent ?? "";
        if (!text.includes(needle)) continue;
        seen.add(region);
        records.push({
          text,
          isPolite: isPolite(region),
          isHidden: isHidden(region),
          wasMountedBefore: before.has(region),
        });
      }
    };
    new MutationObserver(scan).observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }, part);
}

function announcements(page: Page): Promise<AnnouncementRecord[]> {
  return page.evaluate(() => window.__hintAnnouncements ?? []);
}

function panelTab(page: Page, name: "Problem" | "Code" | "Results"): Locator {
  return page.getByRole("tablist", { name: "Solver panels" }).getByRole("tab", { name });
}

/** The live regions on the page whose text contains `part`. */
function liveRegionsWith(page: Page, part: string): Promise<number> {
  return page.evaluate((needle) => {
    const selector =
      '[aria-live="polite"], [aria-live="assertive"], [role="status"], [role="alert"], [role="log"]';
    return Array.from(document.querySelectorAll(selector)).filter(
      (region) =>
        region.getAttribute("aria-live") !== "off" && (region.textContent ?? "").includes(needle),
    ).length;
  }, part);
}

/** Checks that the Problem panel shows "Hint 1" then the first hint, "Hint 2" then the second. */
async function expectNumberedHints(page: Page, parts: string[]): Promise<void> {
  const panel = page.getByTestId("problem-panel");
  for (const [index, part] of parts.entries()) {
    await expect(panel.getByText(new RegExp(`^Hint ${index + 1}:?$`))).toBeVisible();
    await expect(panel.getByText(part, { exact: false })).toBeVisible();
  }
  await expect
    .poll(async () => {
      const text = (await panel.textContent()) ?? "";
      let cursor = 0;
      for (const [index, part] of parts.entries()) {
        const label = text.indexOf(`Hint ${index + 1}`, cursor);
        const body = label < 0 ? -1 : text.indexOf(part, label);
        if (body < 0) return false;
        cursor = body + part.length;
      }
      return true;
    })
    .toBe(true);
}

/** `requester` asks from the Problem tab, moves to the Code tab, and `approver` approves. */
async function requestFromCodeTab(
  requester: Page,
  approver: Page,
  announcedPart: string,
): Promise<void> {
  await panelTab(requester, "Problem").click();
  const requestButton = requester.getByTestId("request-hint-button");
  await expect(requestButton).toBeEnabled({ timeout: 5_000 });
  await requestButton.click();
  await panelTab(requester, "Code").click();
  await expect(panelTab(requester, "Code")).toHaveAttribute("aria-selected", "true");
  await recordAnnouncements(requester, announcedPart);

  // The consent window in the browser tests is 1.5 seconds.
  await expect(approver.getByTestId("hint-consent-card")).toBeVisible();
  await approver.getByTestId("approve-hint-button").click();
}

async function reloadIntoSolver(page: Page): Promise<void> {
  await page.reload();
  await expect(page.getByTestId("room-header")).toBeVisible();
  await goToSolver(page);
  await expect(page.getByTestId("problem-title")).toContainText("Group Anagrams");
}

test.describe("delivered hints at phone width (AC-M9a, AC-M9c, AC-M3b)", () => {
  test.beforeEach(async ({ request }) => {
    await resetTestState(request);
  });

  for (const viewport of [PHONE, DESKTOP])
    test(`Review opens the hidden problem and focuses Approve at ${viewport.width}px`, async ({
      browser,
      page,
    }) => {
      const code = await createRoom(page, { displayName: "Alice" });
      const bob = await browser.newPage({ viewport });
      await joinRoom(bob, code, "Bob");
      await goToProblems(page);
      await selectProblem(page, "group-anagrams");
      await goToSolver(bob);
      // Mount both editors before the 1.5 second consent window starts.
      await Promise.all(
        [page, bob].map((p) => p.waitForFunction(() => Boolean(window.__codeshareEditor))),
      );
      if (viewport === PHONE) await panelTab(bob, "Code").click();
      else await bob.getByRole("button", { name: "Hide problem panel" }).click();
      const review = bob.getByRole("button", { name: "Review" });
      await Promise.all([review.press("Enter"), page.getByTestId("request-hint-button").click()]);
      const approve = bob.getByTestId("approve-hint-button");
      await Promise.all([expect(approve).toBeFocused(), expect(approve).toBeInViewport()]);
      if (viewport === PHONE) {
        // Leave the Problem tab in the same turn as Approve, before the server can answer.
        await approve.evaluate((button) => {
          (button as HTMLButtonElement).click();
          const codeTab = Array.from(document.querySelectorAll<HTMLElement>('[role="tab"]')).find(
            (tab) => tab.textContent === "Code",
          );
          codeTab?.click();
          if (!codeTab) throw new Error("Code tab missing");
        });
        await expect(panelTab(bob, "Problem")).toHaveAttribute("aria-selected", "true");
      } else await approve.click();
      await expect(review).toBeHidden();
      await expectNumberedHints(bob, [HINT_1_PART]);
      await bob.close();
    });
  test("a stored hint moves the requester to the Problem tab and is announced from a visible region", async ({
    browser,
    page,
  }) => {
    await page.setViewportSize(PHONE);
    const roomCode = await createRoom(page, { displayName: "Alice" });
    const bob = await browser.newPage({ viewport: DESKTOP });
    await joinRoom(bob, roomCode, "Bob");

    await goToProblems(page);
    await selectProblem(page, "group-anagrams");
    await goToSolver(page);
    await goToSolver(bob);
    await expect(panelTab(page, "Problem")).toBeVisible();

    // First stored hint: Alice asks, waits on the Code tab, and Bob approves.
    await requestFromCodeTab(page, bob, HINT_1_PART);

    await expect(panelTab(page, "Problem")).toHaveAttribute("aria-selected", "true");
    await expectNumberedHints(page, [HINT_1_PART]);
    await expect.poll(() => announcements(page).then((list) => list.length)).toBeGreaterThan(0);
    const first = await announcements(page);
    // Announced once: 1 live region reads the hint.
    expect(first).toHaveLength(1);
    expect(first[0]?.isPolite).toBe(true);
    expect(first[0]?.wasMountedBefore, "region mounted before the hint arrived").toBe(true);
    expect(first[0]?.isHidden, "region hidden while the Code tab shows").toBe(false);
    expect(first[0]?.text).toContain("Hint 1");

    // Second stored hint, after the cooldown: it is added under the first one.
    // The hint cooldown in the browser tests is 1s.
    await page.waitForTimeout(1_100);
    await requestFromCodeTab(page, bob, HINT_2_PART);

    await expect(panelTab(page, "Problem")).toHaveAttribute("aria-selected", "true");
    await expectNumberedHints(page, [HINT_1_PART, HINT_2_PART]);
    await expect.poll(() => announcements(page).then((list) => list.length)).toBeGreaterThan(0);
    const second = await announcements(page);
    expect(second).toHaveLength(1);
    expect(second[0]?.isPolite).toBe(true);
    expect(second[0]?.wasMountedBefore, "region mounted before the hint arrived").toBe(true);
    expect(second[0]?.isHidden, "region hidden while the Code tab shows").toBe(false);
    expect(second[0]?.text).toContain("Hint 2");
    await expectNumberedHints(bob, [HINT_1_PART, HINT_2_PART]);

    // A reload of both pages keeps both numbered hints and announces nothing (R-13, R-22).
    await reloadIntoSolver(page);
    await reloadIntoSolver(bob);
    for (const viewer of [page, bob]) {
      await expectNumberedHints(viewer, [HINT_1_PART, HINT_2_PART]);
      const panel = viewer.getByTestId("problem-panel");
      await expect(panel).toContainText("Hints remaining: 0/2");
      await expect(panel.getByTestId("request-hint-button")).toBeDisabled();
      expect(await liveRegionsWith(viewer, HINT_1_PART)).toBe(0);
      expect(await liveRegionsWith(viewer, HINT_2_PART)).toBe(0);
    }
    expect(HINT_1).toContain(HINT_1_PART);
    expect(HINT_2).toContain(HINT_2_PART);

    await bob.close();
  });
});
