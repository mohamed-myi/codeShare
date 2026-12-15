import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";

// Status, Privacy and Terms (longrun live-test-fixes, task b07-status-legal): AC-L16b, AC-XB7,
// AC-L17a and AC-L20, checked against real boxes in a browser (R-17). /api/status is routed to
// a fixture with a 40-character version and history across midnight.

const FULL_HASH = "0123456789abcdef0123456789abcdef01234567";
const SHORT_HASH = FULL_HASH.slice(0, 7);
const PHONE = { width: 375, height: 740 };
const NARROW = { width: 320, height: 640 };
const DESKTOP = { width: 1280, height: 800 };
const MIN_CONTROL_PX = 24;

// The browser runs in UTC, so this history crosses local midnight.
test.use({ timezoneId: "UTC" });

function historyAcrossMidnight() {
  const start = Date.parse("2026-12-12T21:05:00.000Z");
  const minutes = [0, 30, 60, 120, 180, 240, 300, 600, 900, 1200, 1439];
  return minutes.map((minute, i) => ({
    bucketTs: new Date(start + minute * 60_000).toISOString(),
    activeRooms: 2 + (i % 3),
    socketConnections: 4 + (i % 4),
    executionsCompleted: i % 5 === 0 ? 0 : 3 + (i % 4),
    executionLatencyP50: 700 + i * 20,
    executionLatencyP95: 1900 + i * 30,
    heapUsedMB: 58 + i,
    eventLoopLagMs: 1 + (i % 3) * 0.4,
  }));
}

const STATUS_FIXTURE = {
  status: "ok",
  uptimeSeconds: 93_784,
  version: FULL_HASH,
  startedAt: "2026-12-12T19:00:00.000Z",
  current: {
    timestamp: "2026-12-13T21:05:00.000Z",
    activeRooms: 4,
    socketConnections: 7,
    yjsConnections: 6,
    executionsToday: 42,
    executionLatency: { p50: 850, p95: 2100, p99: 4200, count: 42 },
    heapUsedMB: 61.2,
    rssMB: 130.4,
    eventLoopLagMs: 1.4,
  },
  dependencies: [
    { name: "judge0", circuitState: "closed", available: true },
    { name: "openai", circuitState: "closed", available: true },
  ],
  counters: {
    roomsCreatedToday: 12,
    hintsDeliveredToday: 4,
    interviewerInterventionsToday: 9,
    scorecardsGeneratedToday: 2,
    rateLimitRejectionsToday: 1,
  },
  history: historyAcrossMidnight(),
};

async function openStatus(page: Page): Promise<void> {
  await page.route("**/api/status", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", json: STATUS_FIXTURE }),
  );
  await page.goto("/status");
  await expect(page.getByRole("heading", { name: "Services" })).toBeVisible();
}

async function openServerDetails(page: Page): Promise<void> {
  const details = page.locator("details").filter({ has: page.getByText("Server details") });
  if (!(await details.first().evaluate((element) => (element as HTMLDetailsElement).open))) {
    await page.getByText("Server details", { exact: true }).click();
  }
  await expect(page.getByRole("img", { name: "Heap used (MB)" })).toBeVisible();
}

async function pageScrollsSideways(page: Page): Promise<boolean> {
  return page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
}

test.describe("Status row (AC-L16b)", () => {
  test("keeps the uptime and version inside the status row at 375 px", async ({ page }) => {
    await page.setViewportSize(PHONE);
    await openStatus(page);
    await expect(page.getByText(SHORT_HASH, { exact: false }).first()).toBeVisible();

    const result = await page.evaluate(
      ({ headline, shortHash }) => {
        // The row is the innermost element that holds both the headline and the version.
        const holders = Array.from(document.querySelectorAll<HTMLElement>("main *")).filter(
          (element) =>
            element.textContent?.includes(headline) && element.textContent.includes(shortHash),
        );
        const row = holders.find(
          (element) =>
            !Array.from(element.children).some((child) => holders.includes(child as HTMLElement)),
        );
        if (!row) return { found: false, outside: [] as string[] };
        const rowBox = row.getBoundingClientRect();
        const outside: string[] = [];
        const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const text = node.textContent ?? "";
          if (!text.includes("up ") && !text.includes(shortHash)) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          for (const box of Array.from(range.getClientRects())) {
            if (box.width === 0 && box.height === 0) continue;
            if (
              box.left < rowBox.left - 0.5 ||
              box.right > rowBox.right + 0.5 ||
              box.top < rowBox.top - 0.5 ||
              box.bottom > rowBox.bottom + 0.5
            ) {
              outside.push(
                `"${text.trim()}" at ${box.left.toFixed(1)}-${box.right.toFixed(1)} outside ${rowBox.left.toFixed(1)}-${rowBox.right.toFixed(1)}`,
              );
            }
          }
        }
        return { found: true, outside };
      },
      { headline: "All systems operational", shortHash: SHORT_HASH },
    );

    expect(result.found, "a status row with the headline and the version").toBe(true);
    expect(result.outside).toEqual([]);
    expect(await pageScrollsSideways(page)).toBe(false);
  });

  test("/status doesn't scroll sideways at 320 px", async ({ page }) => {
    await page.setViewportSize(NARROW);
    await openStatus(page);
    expect(await pageScrollsSideways(page)).toBe(false);
    await openServerDetails(page);
    expect(await pageScrollsSideways(page)).toBe(false);
  });
});

test.describe("320 px reflow test (AC-XB7)", () => {
  test("the reflow loop in 70-a11y.spec.ts checks /status, /privacy and /terms", () => {
    const here = path.dirname(test.info().file);
    const source = readFileSync(path.join(here, "70-a11y.spec.ts"), "utf8");
    const loops = Array.from(source.matchAll(/for\s*\(\s*const\s+\w+\s+of\s+\[([^\]]*)\]/g)).map(
      (match) => match[1] ?? "",
    );
    const reflowLoop = loops.find((list) => list.includes('"/privacy"'));
    expect(reflowLoop, "the loop over the legal pages").toBeDefined();
    for (const route of ["/status", "/privacy", "/terms"]) {
      expect(reflowLoop).toContain(`"${route}"`);
    }
    const loopStart = source.indexOf(reflowLoop ?? "");
    const loopBody = source.slice(loopStart, loopStart + 2000);
    expect(loopBody).toMatch(/width:\s*320/);
    expect(loopBody).toContain("scrollWidth");
  });
});

type LabelTouch = { chart: string; label: string; line: string; gap: number };
type ChartLabels = { chart: string; labels: string[] };

/** Measures every chart's value labels against its gridlines and its baseline. */
async function measureChartLabels(page: Page): Promise<{
  charts: ChartLabels[];
  touches: LabelTouch[];
}> {
  return page.evaluate(() => {
    const NUMBER = /^\d+(?:\.\d+)?(?:ms|MB)?$/;
    const MIN_GAP = 1;
    const charts: ChartLabels[] = [];
    const touches: LabelTouch[] = [];

    type Segment = { name: string; left: number; right: number; y: number };

    for (const svg of Array.from(document.querySelectorAll<SVGSVGElement>("figure svg"))) {
      const figure = svg.closest("figure");
      if (!figure) continue;
      const chart = svg.getAttribute("aria-label") ?? "chart";
      const segments: Segment[] = [];

      for (const line of Array.from(svg.querySelectorAll("line"))) {
        if (line.getAttribute("y1") !== line.getAttribute("y2")) continue;
        const box = line.getBoundingClientRect();
        segments.push({
          name: `gridline at ${box.top.toFixed(1)}`,
          left: box.left,
          right: box.right,
          y: box.top + box.height / 2,
        });
      }
      // The filled area closes along the baseline, so its bottom edge is the baseline.
      for (const area of Array.from(svg.querySelectorAll("path"))) {
        const fill = area.getAttribute("fill");
        if (!fill || fill === "none") continue;
        const box = area.getBoundingClientRect();
        segments.push({
          name: `baseline at ${box.bottom.toFixed(1)}`,
          left: box.left,
          right: box.right,
          y: box.bottom,
        });
      }

      const labelElements = Array.from(figure.querySelectorAll<Element>("*")).filter(
        (element) =>
          element.children.length === 0 &&
          !element.closest("table") &&
          !element.closest("summary") &&
          NUMBER.test((element.textContent ?? "").trim()),
      );
      const labels: string[] = [];
      for (const element of labelElements) {
        const style = window.getComputedStyle(element);
        if (style.display === "none" || style.visibility === "hidden") continue;
        const range = document.createRange();
        range.selectNodeContents(element);
        const box = range.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) continue;
        const text = (element.textContent ?? "").trim();
        labels.push(text);
        for (const segment of segments) {
          const overlapsX = box.right > segment.left && box.left < segment.right;
          if (!overlapsX) continue;
          const gap =
            segment.y < box.top
              ? box.top - segment.y
              : segment.y > box.bottom
                ? segment.y - box.bottom
                : 0;
          if (gap < MIN_GAP) {
            touches.push({ chart, label: text, line: segment.name, gap });
          }
        }
      }
      charts.push({ chart, labels });
    }
    return { charts, touches };
  });
}

test.describe("Chart value labels (AC-L17a)", () => {
  for (const viewport of [PHONE, DESKTOP]) {
    test(`value labels don't touch a gridline or the baseline at ${viewport.width} px`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await openStatus(page);
      await openServerDetails(page);

      const { charts, touches } = await measureChartLabels(page);
      expect(charts.map((entry) => entry.chart)).toEqual(
        expect.arrayContaining([
          "Run latency (24h)",
          "Completed runs per minute (24h)",
          "Heap used (MB)",
          "Event loop lag (ms)",
        ]),
      );
      for (const entry of charts) {
        expect(entry.labels, `${entry.chart} shows "0"`).toContain("0");
        expect(
          entry.labels.length,
          `${entry.chart} shows "0" and a top value`,
        ).toBeGreaterThanOrEqual(2);
      }
      expect(touches).toEqual([]);

      await page.evaluate(() => document.fonts.ready);
      const axes = await page.locator('figure svg[role="img"]').evaluateAll((plots) =>
        plots.map((plot) => {
          const range = plot.getBoundingClientRect();
          const labels = [...(plot.closest("figure")?.querySelectorAll("span") ?? [])]
            .filter((item) => /^Dec \d+, \d\d:\d\d$/.test(item.textContent ?? ""))
            .map((item) => item.getBoundingClientRect());
          return {
            chart: plot.getAttribute("aria-label"),
            first: labels[0]?.left - range.left,
            last: labels[1]?.right - range.right,
          };
        }),
      );
      expect(axes).toHaveLength(charts.length);
      for (const axis of axes) {
        expect(axis.first, `${axis.chart} first time label aligns with first point`).toBeCloseTo(
          0,
          1,
        );
        expect(axis.last, `${axis.chart} last time label aligns with last point`).toBeCloseTo(0, 1);
      }
    });
  }
});

type SmallControl = { page: string; tag: string; text: string; height: number };

/** Every visible link, button and summary whose box, or any line of it, is under 24 px tall. */
async function findSmallControls(
  page: Page,
  pagePath: string,
): Promise<{
  checked: string[];
  small: SmallControl[];
}> {
  return page.evaluate(
    ({ min, pagePath }) => {
      const checked: string[] = [];
      const small: SmallControl[] = [];
      for (const element of Array.from(
        document.querySelectorAll<HTMLElement>("a[href], button, summary"),
      )) {
        const style = window.getComputedStyle(element);
        if (style.display === "none" || style.visibility === "hidden") continue;
        const box = element.getBoundingClientRect();
        // Hidden content (a closed details element) and visually hidden skip links have no box.
        if (box.width <= 1 || box.height <= 1) continue;
        const text = (element.textContent ?? "").trim() || element.getAttribute("aria-label") || "";
        checked.push(text);
        const lineHeights = Array.from(element.getClientRects())
          .filter((rect) => rect.width > 0)
          .map((rect) => rect.height);
        const height = Math.min(box.height, ...lineHeights);
        if (height < min - 0.5) {
          small.push({ page: pagePath, tag: element.tagName.toLowerCase(), text, height });
        }
      }
      return { checked, small };
    },
    { min: MIN_CONTROL_PX, pagePath },
  );
}

test.describe("Control heights on Status, Privacy and Terms (AC-L20)", () => {
  for (const viewport of [PHONE, DESKTOP]) {
    test(`every visible link, button and summary is at least 24 px tall at ${viewport.width} px`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);

      await openStatus(page);
      let result = await findSmallControls(page, "/status");
      expect(result.checked).toEqual(
        expect.arrayContaining([
          "Home",
          "Privacy",
          "Terms",
          "Status",
          "View as table",
          "Server details",
        ]),
      );
      expect(result.small).toEqual([]);
      await openServerDetails(page);
      result = await findSmallControls(page, "/status (Server details open)");
      expect(result.small).toEqual([]);

      for (const pagePath of ["/privacy", "/terms"]) {
        await page.goto(pagePath);
        await page.getByRole("heading", { level: 1 }).waitFor();
        result = await findSmallControls(page, pagePath);
        expect(result.checked).toEqual(
          expect.arrayContaining(["Home", "Privacy", "Terms", "Status"]),
        );
        // The legal text has links inside sentences (at least the contact address).
        const footerLabels = new Set([
          "Home",
          "Privacy",
          "Terms",
          "Status",
          "CodeShare",
          "Skip to content",
        ]);
        expect(result.checked.filter((text) => !footerLabels.has(text)).length).toBeGreaterThan(0);
        expect(result.small).toEqual([]);
      }
    });
  }
});
