import { expect, type Page, test } from "@playwright/test";
import {
  createRoom,
  goToProblems,
  joinRoom,
  readEditorCode,
  resetTestState,
  selectProblem,
  setEditorCode,
  setStubScenario,
} from "../support/app";

// Acceptance tests for longrun live-test-fixes task e05-problems-page, checked against real
// boxes and computed styles in a browser (R-17).
// AC-L9: the Difficulty control reads "All difficulties", not cut, at 1280 by 800 and 800 by 800.
// AC-L33: a candidate's disabled rows have computed opacity 0.4 after their entry animation,
// and a row that becomes disabled later reaches 0.4 within 200 ms.
// AC-XE8: rows disabled during a run are dimmed the same way (the AC-L33 check, for a peer).
// AC-L12: the filters come back after a reload and after a trip to the Solver.

const DESKTOP = { width: 1280, height: 800 };
const NARROW = { width: 800, height: 800 };
const DIMMED = 0.4;
const OPACITY_TOLERANCE = 0.005;
/** The longest stagger delay (400 ms) plus the 300 ms animation, with room to spare. */
const ANIMATION_SETTLE_MS = 3_000;

/** True once no problem row has an entry animation still running or waiting on its delay. */
function rowAnimationsDone(): boolean {
  return document.getAnimations().every((animation) => {
    const target = (animation.effect as KeyframeEffect | null)?.target;
    const isRow = target instanceof Element && target.matches('[data-testid^="problem-option-"]');
    return !isRow || animation.playState !== "running";
  });
}

async function rowOpacity(page: Page, slug: string): Promise<number> {
  return page
    .getByTestId(`problem-option-${slug}`)
    .evaluate((row) => Number.parseFloat(window.getComputedStyle(row).opacity));
}

type ClipReport = {
  text: string;
  comboboxScroll: number;
  comboboxClient: number;
  label: { text: string; scroll: number; client: number; right: number } | null;
  textRight: number;
  textLeft: number;
  comboboxLeft: number;
  comboboxRight: number;
};

/** Measures the Difficulty trigger and the element that holds its visible text. */
async function measureDifficulty(page: Page): Promise<ClipReport> {
  const combobox = page.getByRole("combobox", { name: "Difficulty" });
  await expect(combobox).toBeVisible();
  return combobox.evaluate((button) => {
    const box = button.getBoundingClientRect();
    const holders = Array.from(button.querySelectorAll<HTMLElement>("*")).filter((el) =>
      (el.textContent ?? "").trim().includes("All difficulties"),
    );
    const holder = holders[holders.length - 1] ?? null;
    let textLeft = Number.POSITIVE_INFINITY;
    let textRight = Number.NEGATIVE_INFINITY;
    const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!(node.textContent ?? "").trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const rect = range.getBoundingClientRect();
      textLeft = Math.min(textLeft, rect.left);
      textRight = Math.max(textRight, rect.right);
    }
    return {
      text: (button.textContent ?? "").trim(),
      comboboxScroll: button.scrollWidth,
      comboboxClient: button.clientWidth,
      label: holder
        ? {
            text: (holder.textContent ?? "").trim(),
            scroll: holder.scrollWidth,
            client: holder.clientWidth,
            right: holder.getBoundingClientRect().right,
          }
        : null,
      textLeft,
      textRight,
      comboboxLeft: box.left,
      comboboxRight: box.right,
    };
  });
}

test.describe("Problems page (e05)", () => {
  test.beforeEach(async ({ request }) => {
    await resetTestState(request);
  });

  for (const viewport of [DESKTOP, NARROW]) {
    test(`AC-L9: "All difficulties" is shown in full at ${viewport.width} by ${viewport.height}`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await createRoom(page, { displayName: "Alice" });
      await goToProblems(page);

      const combobox = page.getByRole("combobox", { name: "Difficulty" });
      await expect(combobox).toHaveText("All difficulties");

      const report = await measureDifficulty(page);
      const detail = JSON.stringify(report);
      expect(report.text, detail).toBe("All difficulties");
      expect(report.label, detail).not.toBeNull();
      if (report.label) {
        // Truncation (ellipsis or clipping) shows as a scroll width past the client width.
        expect(report.label.scroll, detail).toBeLessThanOrEqual(report.label.client);
      }
      expect(report.comboboxScroll, detail).toBeLessThanOrEqual(report.comboboxClient);
      expect(report.textLeft, detail).toBeGreaterThanOrEqual(report.comboboxLeft - 0.5);
      expect(report.textRight, detail).toBeLessThanOrEqual(report.comboboxRight + 0.5);

      // The trigger isn't covered by the next control in the filter bar.
      const overlaps = await page.getByTestId("problems-filter-bar").evaluate((bar) => {
        const trigger = bar.querySelector<HTMLElement>(
          '[role="combobox"][aria-label="Difficulty"]',
        );
        if (!trigger) return ["no trigger"];
        const t = trigger.getBoundingClientRect();
        return Array.from(bar.querySelectorAll<HTMLElement>("input, button"))
          .filter((el) => el !== trigger && !trigger.contains(el))
          .filter((el) => {
            const r = el.getBoundingClientRect();
            if (r.width === 0 || r.height === 0) return false;
            const x = Math.min(t.right, r.right) - Math.max(t.left, r.left);
            const y = Math.min(t.bottom, r.bottom) - Math.max(t.top, r.top);
            return x > 0.5 && y > 0.5;
          })
          .map((el) => el.getAttribute("aria-label") ?? el.textContent ?? el.tagName);
      });
      expect(overlaps).toEqual([]);
    });
  }

  test("AC-L33: a candidate's disabled rows settle at opacity 0.4 after the entry animation", async ({
    browser,
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    const roomCode = await createRoom(page, { displayName: "Interviewer", mode: "interview" });
    const candidate = await browser.newPage({ viewport: DESKTOP });
    await joinRoom(candidate, roomCode, "Candidate");
    await goToProblems(candidate);

    const rows = candidate.locator('[data-testid^="problem-option-"]');
    await expect(rows.first()).toBeDisabled();
    // The first row and a row late in the stagger (the longest delay).
    const slugs = await rows.evaluateAll((elements) =>
      elements
        .slice(0, 12)
        .map((el) => (el.getAttribute("data-testid") ?? "").replace(/^problem-option-/, "")),
    );
    expect(slugs.length).toBeGreaterThanOrEqual(10);
    for (const slug of [slugs[0], slugs[9]]) {
      if (!slug) throw new Error("Missing row");
      await expect(candidate.getByTestId(`problem-option-${slug}`)).toBeDisabled();
      await expect
        .poll(() => rowOpacity(candidate, slug), { timeout: ANIMATION_SETTLE_MS })
        .toBeCloseTo(DIMMED, 2);
    }

    // After every animation has ended, the rows stay dimmed.
    await candidate.waitForFunction(rowAnimationsDone);
    for (const slug of [slugs[0], slugs[9]]) {
      if (!slug) continue;
      expect(Math.abs((await rowOpacity(candidate, slug)) - DIMMED)).toBeLessThan(
        OPACITY_TOLERANCE,
      );
    }

    // The interviewer's rows are enabled and fully opaque.
    await goToProblems(page);
    const first = slugs[0] ?? "";
    await expect(page.getByTestId(`problem-option-${first}`)).toBeEnabled();
    await expect.poll(() => rowOpacity(page, first), { timeout: ANIMATION_SETTLE_MS }).toBe(1);

    await candidate.close();
  });

  test("AC-L33 and AC-XE8: a row disabled by a partner's run reaches 0.4 within 200 ms", async ({
    browser,
    page,
    request,
  }) => {
    await page.setViewportSize(DESKTOP);
    const roomCode = await createRoom(page, { displayName: "Alice" });
    const bob = await browser.newPage({ viewport: DESKTOP });
    await joinRoom(bob, roomCode, "Bob");

    await goToProblems(page);
    await selectProblem(page, "two-sum");
    await expect.poll(() => readEditorCode(page)).toContain("def twoSum");
    await setEditorCode(
      page,
      "class Solution:\n    def twoSum(self, nums, target):\n        # codeshare-stub:pass-all\n        return [0, 1]\n",
    );
    await setStubScenario(request, { judge0: { delayMs: 3_000 } });

    await goToProblems(bob);
    const row = bob.getByTestId("problem-option-valid-anagram");
    await expect(row).toBeEnabled();
    await expect
      .poll(() => rowOpacity(bob, "valid-anagram"), { timeout: ANIMATION_SETTLE_MS })
      .toBe(1);
    await bob.waitForFunction(rowAnimationsDone);

    // Watch the row in Bob's page: time from the moment it becomes disabled until its
    // computed opacity reaches 0.4.
    const elapsed = bob.evaluate(
      ({ target, tolerance }) =>
        new Promise<number>((resolve, reject) => {
          const el = document.querySelector<HTMLButtonElement>(
            '[data-testid="problem-option-valid-anagram"]',
          );
          if (!el) {
            reject(new Error("row not found"));
            return;
          }
          const giveUp = window.setTimeout(() => reject(new Error("row never dimmed")), 10_000);
          const startTiming = (disabledAt: number) => {
            const tick = () => {
              const opacity = Number.parseFloat(window.getComputedStyle(el).opacity);
              if (Math.abs(opacity - target) < tolerance) {
                window.clearTimeout(giveUp);
                resolve(performance.now() - disabledAt);
                return;
              }
              if (performance.now() - disabledAt > 2_000) {
                window.clearTimeout(giveUp);
                resolve(Number.POSITIVE_INFINITY);
                return;
              }
              requestAnimationFrame(tick);
            };
            tick();
          };
          const observer = new MutationObserver(() => {
            if (el.disabled) {
              observer.disconnect();
              startTiming(performance.now());
            }
          });
          observer.observe(el, { attributes: true, attributeFilter: ["disabled"] });
        }),
      { target: DIMMED, tolerance: OPACITY_TOLERANCE },
    );

    await page.getByTestId("run-code-button").click();
    await expect(row).toBeDisabled();
    expect(await elapsed).toBeLessThanOrEqual(200);

    await expect(page.getByTestId("results-panel")).toContainText("3/3 passed");
    await expect(row).toBeEnabled();
    await bob.close();
  });

  test("AC-L12: the search and filters come back after a reload and a trip to the Solver", async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    await createRoom(page, { displayName: "Alice" });
    await goToProblems(page);

    const search = page.getByRole("textbox", { name: /search problems/i });
    await search.fill("graph");
    await page.getByRole("combobox", { name: "Difficulty" }).click();
    await page.getByRole("option", { name: "Medium" }).click();
    const count = page.getByTestId("problem-count");
    await expect(count).toHaveText(/^\d+ of \d+$/);
    const filteredCount = await count.textContent();
    const shownSlugs = await page
      .locator('[data-testid^="problem-option-"]')
      .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-testid")));
    expect(shownSlugs.length).toBeGreaterThan(0);

    await page.reload();
    await expect(page.getByTestId("problems-page")).toBeVisible();
    await expect(search).toHaveValue("graph");
    await expect(page.getByRole("combobox", { name: "Difficulty" })).toHaveText("Medium");
    await expect(count).toHaveText(filteredCount ?? "");

    await selectProblem(page, (shownSlugs[0] ?? "").replace(/^problem-option-/, ""));
    await goToProblems(page);
    await expect(search).toHaveValue("graph");
    await expect(page.getByRole("combobox", { name: "Difficulty" })).toHaveText("Medium");
    await expect(count).toHaveText(filteredCount ?? "");
  });
});
