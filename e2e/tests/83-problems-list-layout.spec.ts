import { type APIRequestContext, expect, type Locator, type Page, test } from "@playwright/test";
import { createRoom, goToProblems, resetTestState, serverUrl } from "../support/app";

// Problems page layout (longrun live-test-fixes, task b05-problems-list): AC-L8a, AC-L13 and
// AC-L14, checked against real boxes and computed styles in a browser (R-17).

const PHONE = { width: 375, height: 740 };
const SMALL_TABLET = { width: 640, height: 800 };
const SCROLL_BY = 1200;

type ListedProblem = { slug: string; title: string; category: string };

async function listProblems(request: APIRequestContext): Promise<ListedProblem[]> {
  const response = await request.get(`${serverUrl}/api/problems`);
  expect(response.ok()).toBeTruthy();
  const body = (await response.json()) as { problems: ListedProblem[] };
  expect(body.problems.length).toBeGreaterThan(20);
  return body.problems;
}

async function openProblemsPage(page: Page): Promise<void> {
  await createRoom(page, { displayName: "Alice" });
  await goToProblems(page);
  await expect(page.locator('[data-testid^="problem-option-"]').first()).toBeVisible();
}

type TitleBox = {
  slug: string;
  found: boolean;
  scrollHeight: number;
  clientHeight: number;
  scrollWidth: number;
  clientWidth: number;
};

/** Measures the innermost element of each row whose text is exactly the problem's title. */
async function measureTitles(page: Page, problems: ListedProblem[]): Promise<TitleBox[]> {
  return page.evaluate((list) => {
    return list.map(({ slug, title }) => {
      const row = document.querySelector(`[data-testid="problem-option-${slug}"]`);
      const candidates = row
        ? Array.from(row.querySelectorAll<HTMLElement>("*")).filter(
            (element) => element.textContent?.trim() === title,
          )
        : [];
      const element = candidates[candidates.length - 1];
      if (!element) {
        return {
          slug,
          found: false,
          scrollHeight: 0,
          clientHeight: 0,
          scrollWidth: 0,
          clientWidth: 0,
        };
      }
      return {
        slug,
        found: true,
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
      };
    });
  }, problems);
}

/** Whether a row shows its category as a visible cell (the group heading is outside the row). */
async function categoryShownInRow(page: Page, problem: ListedProblem): Promise<boolean> {
  return page.evaluate(({ slug, category }) => {
    const row = document.querySelector(`[data-testid="problem-option-${slug}"]`);
    if (!row) return false;
    return Array.from(row.querySelectorAll<HTMLElement>("*")).some((element) => {
      if (element.textContent?.trim() !== category) return false;
      const style = window.getComputedStyle(element);
      const box = element.getBoundingClientRect();
      return (
        style.display !== "none" && style.visibility !== "hidden" && box.width > 0 && box.height > 0
      );
    });
  }, problem);
}

async function rowHeights(page: Page): Promise<Array<{ slug: string; height: number }>> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>('[data-testid^="problem-option-"]')).map(
      (row) => ({
        slug: row.dataset.testid ?? "",
        height: row.getBoundingClientRect().height,
      }),
    ),
  );
}

/** Tabs from the search box until a problem row has keyboard focus. */
async function tabToFirstRow(page: Page): Promise<Locator> {
  await page.getByRole("textbox", { name: /search problems/i }).focus();
  for (let press = 0; press < 12; press += 1) {
    await page.keyboard.press("Tab");
    const onRow = await page.evaluate(
      () =>
        document.activeElement?.getAttribute("data-testid")?.startsWith("problem-option-") ?? false,
    );
    if (onRow) return page.locator(":focus");
  }
  throw new Error("Tab never reached a problem row");
}

async function focusOutline(row: Locator) {
  return row.evaluate((element) => {
    const style = window.getComputedStyle(element);
    return {
      focusVisible: element.matches(":focus-visible"),
      outlineStyle: style.outlineStyle,
      outlineWidth: Number.parseFloat(style.outlineWidth),
      outlineOffset: Number.parseFloat(style.outlineOffset),
    };
  });
}

test.describe("Problems page layout", () => {
  test.beforeEach(async ({ request }) => {
    await resetTestState(request);
  });

  test("AC-L8a: no title is cut at 375 px, and rows are single-line with the category at 640 px", async ({
    page,
    request,
  }) => {
    const problems = await listProblems(request);
    await page.setViewportSize(PHONE);
    await openProblemsPage(page);

    await page.evaluate(() => document.fonts.ready);
    const phoneTitles = await measureTitles(page, problems);
    for (const box of phoneTitles) {
      expect(box.found, `title element of ${box.slug}`).toBe(true);
      expect(box.scrollHeight, `${box.slug} title is cut vertically at 375 px`).toBeLessThanOrEqual(
        box.clientHeight,
      );
      expect(
        box.scrollWidth,
        `${box.slug} title is cut horizontally at 375 px`,
      ).toBeLessThanOrEqual(box.clientWidth);
    }
    for (const problem of problems.slice(0, 5)) {
      expect(
        await categoryShownInRow(page, problem),
        `${problem.slug} shows a category column at 375 px`,
      ).toBe(false);
    }

    await page.setViewportSize(SMALL_TABLET);
    await expect.poll(() => categoryShownInRow(page, problems[0])).toBe(true);
    for (const problem of problems) {
      expect(
        await categoryShownInRow(page, problem),
        `${problem.slug} category column at 640 px`,
      ).toBe(true);
    }
    for (const { slug, height } of await rowHeights(page)) {
      expect(height, `${slug} row height at 640 px`).toBeGreaterThanOrEqual(44);
      expect(height, `${slug} row height at 640 px`).toBeLessThanOrEqual(52);
    }
  });

  for (const viewport of [PHONE, SMALL_TABLET]) {
    test(`AC-L13: a focused row draws its outline inside the row at ${viewport.width} px`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await openProblemsPage(page);

      const row = await tabToFirstRow(page);
      const outline = await focusOutline(row);
      expect(outline.focusVisible).toBe(true);
      expect(outline.outlineStyle).not.toBe("none");
      expect(outline.outlineWidth).toBeGreaterThan(0);
      expect(outline.outlineOffset).toBeLessThanOrEqual(-outline.outlineWidth);
    });
  }

  test("AC-L14: opening Filters at 375 px after a scroll keeps the list in place", async ({
    page,
  }) => {
    await page.setViewportSize(PHONE);
    await openProblemsPage(page);

    const scroller = page.getByTestId("problems-page");
    await scroller.evaluate((element, by) => {
      element.scrollTop = by;
    }, SCROLL_BY);
    await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBe(SCROLL_BY);
    const before = await scroller.evaluate((element) => element.scrollTop);

    const filters = page.getByRole("button", { name: /^Filters\b/ });
    await expect(filters).toBeInViewport();
    await filters.click();

    const category = page.getByRole("combobox", { name: "Category" });
    await expect(category).toBeFocused();
    await expect(category).toBeInViewport({ ratio: 1 });

    const panel = page.locator("#problems-phone-filters");
    await expect(panel).toBeVisible();
    // The open panel sits in the sticky bar under the search box.
    expect(
      await panel.evaluate(
        (element) => element.closest('[data-testid="problems-filter-bar"]') !== null,
      ),
    ).toBe(true);
    const panelHeight = (await panel.boundingBox())?.height ?? 0;
    expect(panelHeight).toBeGreaterThan(0);

    const after = await scroller.evaluate((element) => element.scrollTop);
    expect(Math.abs(after - before)).toBeLessThanOrEqual(panelHeight);
  });
});
