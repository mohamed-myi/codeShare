import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  createRoom,
  goToProblems,
  goToSolver,
  resetTestState,
  selectProblem,
} from "../support/app";

// Acceptance tests for longrun live-test-fixes task e01-solver-panels, with the real
// react-resizable-panels library and the real CSS (R-17), at 1280 by 800.
// AC-M6a: the panel toggles' labels follow the panels, whatever collapsed or opened them.
// AC-M6b: opening a collapsed panel gives it at least its minimum size.
// AC-M10: each resize handle is at least 4 px across and shows the 2 px focus outline above
// the panels next to it.
// AC-L35: the right column keeps at least 30% of the Solver width.
// AC-XE1: the editor keeps at least 25% of the column height; open results at least 15%.
// AC-XE2: after a reload both panels are open, and an earlier release's layout still loads.
// AC-XE3: each handle shows a 1 px line that gets stronger on hover, keyboard focus and drag.

const DESKTOP = { width: 1280, height: 800 };
const LAYOUT_KEY = "codeshare:layout";
/** Room for subpixel rounding in the library's percent layout. */
const TOLERANCE_PX = 1.5;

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

function problemHandle(page: Page): Locator {
  return page.getByRole("separator", { name: "Resize problem panel" });
}

function resultsHandle(page: Page): Locator {
  return page.getByRole("separator", { name: "Resize results panel" });
}

function problemToggle(page: Page): Locator {
  return page.getByTestId("toggle-problem-panel");
}

function resultsToggle(page: Page): Locator {
  return page.getByTestId("toggle-results-panel");
}

function panel(page: Page, id: "problem" | "right-col" | "editor" | "results"): Locator {
  return page.locator(`[data-panel][id="${id}"]`);
}

async function solverWidth(page: Page): Promise<number> {
  return (await boxOf(page.getByTestId("solver-page"))).width;
}

async function columnHeight(page: Page): Promise<number> {
  return (await boxOf(panel(page, "right-col"))).height;
}

async function openSolver(page: Page): Promise<void> {
  await page.setViewportSize(DESKTOP);
  await createRoom(page, { displayName: "Alice" });
  await goToProblems(page);
  await selectProblem(page, "two-sum");
  await expect(page.getByTestId("solver-page")).toBeVisible();
  // Attached, not visible: a 0 px handle must fail on its own criterion (AC-M10), not here.
  await expect(problemHandle(page)).toBeAttached();
  await expect(resultsHandle(page)).toBeAttached();
}

async function reloadIntoSolver(page: Page): Promise<void> {
  await page.reload();
  await expect(page.getByTestId("room-header")).toBeVisible();
  await goToSolver(page);
  await expect(problemHandle(page)).toBeAttached();
}

/** Drags a handle's center to a point, in small steps so the library sees a drag. */
async function dragHandleTo(page: Page, handle: Locator, x: number, y: number): Promise<void> {
  const box = await boxOf(handle);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, y, { steps: 12 });
  await page.mouse.up();
}

/** Focus by keyboard, so the handle matches :focus-visible. */
async function focusWithKeyboard(page: Page, handle: Locator): Promise<void> {
  await handle.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(handle).toBeFocused();
}

async function collapseResultsByDrag(page: Page): Promise<void> {
  const column = await boxOf(panel(page, "right-col"));
  const handle = await boxOf(resultsHandle(page));
  await dragHandleTo(
    page,
    resultsHandle(page),
    handle.x + handle.width / 2,
    column.y + column.height - 2,
  );
  await expect.poll(async () => (await boxOf(panel(page, "results"))).height).toBeLessThan(1);
}

// ---------------------------------------------------------------------------
// Colors

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** Parses rgb(), rgba() and color(srgb ...) as Chrome serializes computed colors. */
function parseColor(value: string): Rgba | null {
  const trimmed = value.trim();
  if (trimmed === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
  const rgb = trimmed.match(
    /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/,
  );
  if (rgb) {
    const alpha = rgb[4];
    return {
      r: Number(rgb[1]),
      g: Number(rgb[2]),
      b: Number(rgb[3]),
      a:
        alpha === undefined
          ? 1
          : alpha.endsWith("%")
            ? Number.parseFloat(alpha) / 100
            : Number(alpha),
    };
  }
  const srgb = trimmed.match(
    /^color\(\s*srgb\s+([\d.e-]+)\s+([\d.e-]+)\s+([\d.e-]+)(?:\s*\/\s*([\d.e-]+%?))?\s*\)$/,
  );
  if (srgb) {
    const alpha = srgb[4];
    return {
      r: Number(srgb[1]) * 255,
      g: Number(srgb[2]) * 255,
      b: Number(srgb[3]) * 255,
      a:
        alpha === undefined
          ? 1
          : alpha.endsWith("%")
            ? Number.parseFloat(alpha) / 100
            : Number(alpha),
    };
  }
  return null;
}

function luminance({ r, g, b }: Rgba): number {
  const channel = (value: number) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function composite(top: Rgba, alpha: number, base: Rgba): Rgba {
  return {
    r: top.r * alpha + base.r * (1 - alpha),
    g: top.g * alpha + base.g * (1 - alpha),
    b: top.b * alpha + base.b * (1 - alpha),
    a: 1,
  };
}

function contrast(a: Rgba, b: Rgba): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

interface LineStyle {
  content: string;
  width: string;
  height: string;
  background: string;
  opacity: string;
  panelBackground: string;
}

/** The handle's ::before line and the first opaque background behind the handle. */
async function lineStyle(handle: Locator): Promise<LineStyle> {
  return handle.evaluate((element) => {
    const line = window.getComputedStyle(element, "::before");
    let panelBackground = "rgb(0, 0, 0)";
    for (let node = element.parentElement; node; node = node.parentElement) {
      const color = window.getComputedStyle(node).backgroundColor;
      if (color && color !== "transparent" && !/,\s*0\)$|\/\s*0\)$/.test(color)) {
        panelBackground = color;
        break;
      }
    }
    return {
      content: line.content,
      width: line.width,
      height: line.height,
      background: line.backgroundColor,
      opacity: line.opacity,
      panelBackground,
    };
  });
}

/** Reads the line once its transition has finished: 2 reads in a row agree. */
async function settledLineStyle(handle: Locator): Promise<LineStyle> {
  let previous = JSON.stringify(await lineStyle(handle));
  for (let attempt = 0; attempt < 30; attempt += 1) {
    await handle.page().waitForTimeout(80);
    const next = JSON.stringify(await lineStyle(handle));
    if (next === previous) return JSON.parse(next) as LineStyle;
    previous = next;
  }
  throw new Error("The handle line did not settle");
}

/** How much the line stands out from the panel background, as a contrast ratio. */
function lineContrast(style: LineStyle): number {
  const line = parseColor(style.background);
  const base = parseColor(style.panelBackground);
  if (!line || !base)
    throw new Error(`Unreadable colors: ${style.background}, ${style.panelBackground}`);
  const alpha = line.a * Number(style.opacity);
  return contrast(composite(line, alpha, base), base);
}

async function moveMouseAway(page: Page): Promise<void> {
  await page.mouse.move(DESKTOP.width - 4, 4);
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
}

// ---------------------------------------------------------------------------

test.describe("Solver panels", () => {
  test.use({ viewport: DESKTOP });

  test.beforeEach(async ({ request }) => {
    await resetTestState(request);
  });

  test("AC-M6a: Home on the problem handle collapses the panel and the toggle follows", async ({
    page,
  }) => {
    await openSolver(page);
    await expect(problemToggle(page)).toHaveAccessibleName("Hide problem panel");

    await problemHandle(page).focus();
    await page.keyboard.press("Home");

    await expect.poll(async () => (await boxOf(panel(page, "problem"))).width).toBeLessThan(1);
    await expect(problemToggle(page)).toHaveAccessibleName("Show problem panel");

    await page.keyboard.press("End");
    await expect.poll(async () => (await boxOf(panel(page, "problem"))).width).toBeGreaterThan(1);
    await expect(problemToggle(page)).toHaveAccessibleName("Hide problem panel");
  });

  test("AC-M6a: a drag below the minimum collapses each panel and its toggle follows", async ({
    page,
  }) => {
    await openSolver(page);

    const solver = await boxOf(page.getByTestId("solver-page"));
    const handle = await boxOf(problemHandle(page));
    await dragHandleTo(page, problemHandle(page), solver.x + 2, handle.y + handle.height / 2);
    await expect.poll(async () => (await boxOf(panel(page, "problem"))).width).toBeLessThan(1);
    await expect(problemToggle(page)).toHaveAccessibleName("Show problem panel");

    await expect(resultsToggle(page)).toHaveAccessibleName("Hide results panel");
    await collapseResultsByDrag(page);
    await expect(resultsToggle(page)).toHaveAccessibleName("Show results panel");

    // Home on the results handle opens the results panel again, and the label follows.
    await resultsHandle(page).focus();
    await page.keyboard.press("Home");
    await expect.poll(async () => (await boxOf(panel(page, "results"))).height).toBeGreaterThan(1);
    await expect(resultsToggle(page)).toHaveAccessibleName("Hide results panel");
  });

  test("AC-M6b: after Home, the problem toggle opens the panel at no less than its minimum", async ({
    page,
  }) => {
    await openSolver(page);
    const width = await solverWidth(page);

    await problemHandle(page).focus();
    await page.keyboard.press("Home");
    await expect(problemToggle(page)).toHaveAccessibleName("Show problem panel");

    await problemToggle(page).click();
    await expect
      .poll(async () => (await boxOf(panel(page, "problem"))).width)
      .toBeGreaterThanOrEqual(width * 0.2 - TOLERANCE_PX);
    await expect(problemToggle(page)).toHaveAccessibleName("Hide problem panel");

    await problemToggle(page).click();
    await expect.poll(async () => (await boxOf(panel(page, "problem"))).width).toBeLessThan(1);
    await expect(problemToggle(page)).toHaveAccessibleName("Show problem panel");
  });

  test("AC-M6b: the results toggle and Run open a collapsed results panel at no less than its minimum", async ({
    page,
  }) => {
    await openSolver(page);

    await collapseResultsByDrag(page);
    await resultsToggle(page).click();
    await expect
      .poll(async () => (await boxOf(panel(page, "results"))).height)
      .toBeGreaterThanOrEqual((await columnHeight(page)) * 0.15 - TOLERANCE_PX);
    await expect(resultsToggle(page)).toHaveAccessibleName("Hide results panel");

    await collapseResultsByDrag(page);
    await expect(resultsToggle(page)).toHaveAccessibleName("Show results panel");
    await page.getByTestId("run-code-button").click();
    await expect
      .poll(async () => (await boxOf(panel(page, "results"))).height)
      .toBeGreaterThanOrEqual((await columnHeight(page)) * 0.15 - TOLERANCE_PX);
    await expect(resultsToggle(page)).toHaveAccessibleName("Hide results panel");
  });

  test("AC-L35: End on the problem handle leaves the right column at least 30% wide", async ({
    page,
  }) => {
    await openSolver(page);
    const width = await solverWidth(page);

    await problemHandle(page).focus();
    await page.keyboard.press("End");

    await expect
      .poll(async () => (await boxOf(panel(page, "problem"))).width)
      .toBeGreaterThan(width * 0.5);
    const rightColumn = await boxOf(panel(page, "right-col"));
    expect(rightColumn.width).toBeGreaterThanOrEqual(width * 0.3 - TOLERANCE_PX);

    for (const id of ["run-code-button", "submit-code-button"]) {
      const button = page.getByTestId(id);
      await expect(button).toBeVisible();
      await expect(button).toBeInViewport({ ratio: 1 });
      const box = await boxOf(button);
      expect(box.x).toBeGreaterThanOrEqual(rightColumn.x - TOLERANCE_PX);
      expect(box.x + box.width).toBeLessThanOrEqual(
        rightColumn.x + rightColumn.width + TOLERANCE_PX,
      );
      await button.click({ trial: true });
    }
  });

  test("AC-XE1: the editor keeps 25% of the column, and open results keep 15%", async ({
    page,
  }) => {
    await openSolver(page);
    const height = await columnHeight(page);

    await resultsHandle(page).focus();
    await page.keyboard.press("Home");
    await expect
      .poll(async () => (await boxOf(panel(page, "results"))).height)
      .toBeGreaterThan(height * 0.5);
    expect((await boxOf(panel(page, "editor"))).height).toBeGreaterThanOrEqual(
      height * 0.25 - TOLERANCE_PX,
    );

    await page.keyboard.press("End");
    await expect
      .poll(async () => (await boxOf(panel(page, "results"))).height)
      .toBeLessThan(height * 0.5);
    const results = (await boxOf(panel(page, "results"))).height;
    expect(
      results < 1 || results >= height * 0.15 - TOLERANCE_PX,
      `results panel height ${results}px of a ${height}px column`,
    ).toBe(true);
    await expect(resultsToggle(page)).toHaveAccessibleName(
      results < 1 ? "Show results panel" : "Hide results panel",
    );
  });

  test("AC-M10: each handle is at least 4 px across and shows the 2 px focus outline above its panels", async ({
    page,
  }) => {
    await openSolver(page);

    for (const [handle, axis] of [
      [problemHandle(page), "width"],
      [resultsHandle(page), "height"],
    ] as const) {
      const box = await boxOf(handle);
      expect(box[axis], `${axis} of the handle`).toBeGreaterThanOrEqual(4);

      await focusWithKeyboard(page, handle);
      const style = await handle.evaluate((element) => {
        const computed = window.getComputedStyle(element);
        return {
          focusVisible: element.matches(":focus-visible"),
          outlineStyle: computed.outlineStyle,
          outlineWidth: computed.outlineWidth,
          outlineColor: computed.outlineColor,
          outlineOffset: computed.outlineOffset,
          position: computed.position,
          zIndex: computed.zIndex,
        };
      });
      expect(style.focusVisible).toBe(true);
      expect(style.outlineStyle).toBe("solid");
      expect(style.outlineWidth).toBe("2px");
      const ring = parseColor(style.outlineColor);
      expect(ring, style.outlineColor).not.toBeNull();
      expect(ring?.a ?? 0).toBeGreaterThan(0);

      // Above the panels next to it: either the handle paints over the later panel (positioned
      // with a z-index above it), or the whole ring is drawn inside the handle's own box.
      const zIndex = Number.parseInt(style.zIndex, 10);
      const raised = style.position !== "static" && Number.isFinite(zIndex) && zIndex >= 1;
      const inside =
        Number.parseFloat(style.outlineOffset) <= -Number.parseFloat(style.outlineWidth);
      expect(raised || inside, JSON.stringify(style)).toBe(true);

      await moveMouseAway(page);
    }
  });

  test("AC-XE3: each handle's 1 px line gets stronger on hover, keyboard focus and drag", async ({
    page,
  }) => {
    await openSolver(page);

    for (const [handle, axis] of [
      [problemHandle(page), "width"],
      [resultsHandle(page), "height"],
    ] as const) {
      await moveMouseAway(page);
      const rest = await settledLineStyle(handle);
      expect(rest.content).not.toBe("none");
      expect(rest[axis], `${axis} of the line`).toBe("1px");
      const restContrast = lineContrast(rest);
      expect(restContrast, "the resting line is visible").toBeGreaterThan(1.05);

      // Pointer at the center of the handle.
      const box = await boxOf(handle);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await expect
        .poll(async () => lineContrast(await lineStyle(handle)))
        .toBeGreaterThan(restContrast);
      // In dark the strong line draws today's color: the accent at 96%.
      await expect
        .poll(async () => {
          const style = await lineStyle(handle);
          const color = parseColor(style.background);
          return color ? Math.round(color.a * Number(style.opacity) * 100) : -1;
        })
        .toBe(96);

      // Keyboard focus, with the pointer away.
      await moveMouseAway(page);
      await expect
        .poll(async () => lineContrast(await lineStyle(handle)))
        .toBeLessThan(restContrast + 0.01);
      await focusWithKeyboard(page, handle);
      await expect
        .poll(async () => lineContrast(await lineStyle(handle)))
        .toBeGreaterThan(restContrast);

      // While dragged.
      await moveMouseAway(page);
      const start = await boxOf(handle);
      const cx = start.x + start.width / 2;
      const cy = start.y + start.height / 2;
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      await page.mouse.move(
        axis === "width" ? DESKTOP.width - 10 : cx,
        axis === "width" ? cy : 10,
        {
          steps: 4,
        },
      );
      await expect(handle).toHaveAttribute("data-separator", "active");
      // Chromium keeps :hover on the captured pointer target even past the clamp.
      // Also measure the same active state without pointer capture or focus.
      const active = await handle.evaluate((element) => {
        const copy = element.cloneNode(false) as HTMLElement;
        copy.removeAttribute("id");
        copy.style.position = "fixed";
        copy.style.left = "-100vw";
        element.after(copy);
        try {
          const line = getComputedStyle(copy, "::before");
          return {
            hoveredOrFocused: copy.matches(":hover, :focus-visible"),
            background: line.backgroundColor,
            opacity: line.opacity,
          };
        } finally {
          copy.remove();
        }
      });
      expect(active.hoveredOrFocused).toBe(false);
      expect(lineContrast({ ...rest, ...active })).toBeGreaterThan(restContrast);
      await expect
        .poll(async () => lineContrast(await lineStyle(handle)))
        .toBeGreaterThan(restContrast);
      await page.mouse.up();
    }
  });

  test("AC-XE2: after a reload both panels are open, also when they were collapsed", async ({
    page,
  }) => {
    await openSolver(page);

    await problemHandle(page).focus();
    await page.keyboard.press("Home");
    await expect(problemToggle(page)).toHaveAccessibleName("Show problem panel");
    await resultsToggle(page).click();
    await expect(resultsToggle(page)).toHaveAccessibleName("Show results panel");

    await reloadIntoSolver(page);

    await expect(problemToggle(page)).toHaveAccessibleName("Hide problem panel");
    await expect(resultsToggle(page)).toHaveAccessibleName("Hide results panel");
    const width = await solverWidth(page);
    expect((await boxOf(panel(page, "problem"))).width).toBeGreaterThanOrEqual(
      width * 0.2 - TOLERANCE_PX,
    );
    expect((await boxOf(panel(page, "results"))).height).toBeGreaterThanOrEqual(
      (await columnHeight(page)) * 0.15 - TOLERANCE_PX,
    );
  });

  test("AC-XE2: a layout saved by an earlier release loads with both panels open and its tab kept", async ({
    page,
  }) => {
    await openSolver(page);
    await page.evaluate((key) => {
      window.localStorage.setItem(
        key,
        JSON.stringify({
          problemCollapsed: true,
          resultsCollapsed: true,
          activeResultsTab: "results",
        }),
      );
    }, LAYOUT_KEY);

    await reloadIntoSolver(page);

    await expect(problemToggle(page)).toHaveAccessibleName("Hide problem panel");
    await expect(resultsToggle(page)).toHaveAccessibleName("Hide results panel");
    expect((await boxOf(panel(page, "problem"))).width).toBeGreaterThan(1);
    expect((await boxOf(panel(page, "results"))).height).toBeGreaterThan(1);
    await expect(
      page.getByRole("tablist", { name: "Results panel" }).getByRole("tab", { name: "Results" }),
    ).toHaveAttribute("aria-selected", "true");
  });
});
