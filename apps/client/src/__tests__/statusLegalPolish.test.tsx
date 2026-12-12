/// <reference types="node" />

// Acceptance tests for longrun ux-fixes task t26-status-legal:
// AC-F65 (Status half), AC-F66, AC-F67, AC-F78, AC-F85, AC-F86 and rule R-9.
// Client tests run without CSS, so sizes and colors are checked through the
// classes and tokens the elements use, resolved against index.css.

import { readFileSync } from "node:fs";
import path from "node:path";
import type { StatusResponse } from "@codeshare/shared";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import type { ComponentType } from "react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { TimeSeriesChart } from "../components/status/TimeSeriesChart.tsx";
import { PrivacyPage } from "../pages/PrivacyPage.tsx";
import { StatusPage } from "../pages/StatusPage.tsx";
import { TermsPage } from "../pages/TermsPage.tsx";
import { server } from "./mocks/server.js";

const INDEX_CSS = readFileSync(path.resolve(__dirname, "../index.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

// --- Token helpers ---------------------------------------------------------

/** Tailwind's built-in font-size scale (rem converted to px). */
const TAILWIND_TEXT_SIZES: Record<string, number> = {
  xs: 12,
  sm: 14,
  base: 16,
  lg: 18,
  xl: 20,
  "2xl": 24,
  "3xl": 30,
  "4xl": 36,
  "5xl": 48,
  "6xl": 60,
  "7xl": 72,
  "8xl": 96,
  "9xl": 128,
};

function lengthToPx(value: string): number | null {
  const match = value.trim().match(/^(\d+(?:\.\d+)?)(px|rem)$/);
  if (!match) return null;
  const amount = Number(match[1]);
  return match[2] === "rem" ? amount * 16 : amount;
}

/** A `--text-<name>` font-size token defined in index.css, in px. */
function cssTextToken(name: string): number | null {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = INDEX_CSS.match(new RegExp(`--text-${escaped}\\s*:\\s*([^;]+);`));
  return match ? lengthToPx(match[1]) : null;
}

type FontSize = { className: string; px: number | null; isToken: boolean };

/** The font-size utility on one element, or null when it has none. */
function fontSizeClassOf(element: Element): FontSize | null {
  for (const className of Array.from(element.classList)) {
    const named = className.match(/^text-([a-z0-9]+(?:-[a-z0-9]+)*)$/);
    if (named) {
      const name = named[1];
      if (name in TAILWIND_TEXT_SIZES) {
        return { className, px: TAILWIND_TEXT_SIZES[name] ?? null, isToken: true };
      }
      const tokenPx = cssTextToken(name);
      if (tokenPx !== null) {
        return { className, px: tokenPx, isToken: true };
      }
      continue;
    }
    const arbitrary = className.match(/^text-\[(?:length:)?([^\]]+)\]$/);
    if (arbitrary) {
      const raw = arbitrary[1];
      const px = lengthToPx(raw);
      if (px !== null) {
        return { className, px, isToken: false };
      }
      const variable = raw.match(/^var\(--text-([a-z0-9-]+)\)$/);
      if (variable) {
        const tokenPx = cssTextToken(variable[1]);
        return { className, px: tokenPx, isToken: tokenPx !== null };
      }
    }
  }
  return null;
}

/** The font size an element gets from its own or its nearest ancestor's class. */
function effectiveFontSize(element: Element): FontSize | null {
  let current: Element | null = element;
  while (current) {
    const size = fontSizeClassOf(current);
    if (size) return size;
    current = current.parentElement;
  }
  return null;
}

const FONT_WEIGHTS: Record<string, number> = {
  thin: 100,
  extralight: 200,
  light: 300,
  normal: 400,
  medium: 500,
  semibold: 600,
  bold: 700,
  extrabold: 800,
  black: 900,
};

function effectiveFontWeight(element: Element): number | null {
  let current: Element | null = element;
  while (current) {
    for (const className of Array.from(current.classList)) {
      const match = className.match(/^font-([a-z]+)$/);
      if (match && match[1] in FONT_WEIGHTS) {
        return FONT_WEIGHTS[match[1]] ?? null;
      }
    }
    current = current.parentElement;
  }
  return null;
}

const COLOR_LITERAL = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb)\(/i;
const COLOR_ATTRIBUTES = ["style", "fill", "stroke", "stop-color", "color", "class"];

/** Every hard-coded color literal or undefined color token in a rendered tree. */
function findColorViolations(root: Element): string[] {
  const violations: string[] = [];
  for (const element of [root, ...Array.from(root.querySelectorAll("*"))]) {
    for (const attribute of COLOR_ATTRIBUTES) {
      const value = element.getAttribute(attribute);
      if (!value) continue;
      if (COLOR_LITERAL.test(value)) {
        violations.push(`<${element.tagName.toLowerCase()} ${attribute}="${value}">`);
      }
      for (const match of value.matchAll(/var\(\s*(--color-[a-z0-9-]+)/gi)) {
        const token = match[1];
        if (!new RegExp(`${token}\\s*:`).test(INDEX_CSS)) {
          violations.push(`undefined token ${token} in <${element.tagName.toLowerCase()}>`);
        }
      }
    }
  }
  return violations;
}

/** Radius classes that don't use the app's radius tokens (sm, md, lg) or full/none. */
function findRadiusViolations(root: Element): string[] {
  const violations: string[] = [];
  for (const element of [root, ...Array.from(root.querySelectorAll("*"))]) {
    for (const className of Array.from(element.classList)) {
      const match = className.match(
        /^rounded(?:-(?:t|r|b|l|tl|tr|br|bl|s|e|ss|se|es|ee))?(?:-(.+))?$/,
      );
      if (!match) continue;
      const size = match[1];
      if (size === undefined || ["sm", "md", "lg", "full", "none"].includes(size)) continue;
      violations.push(className);
    }
  }
  return violations;
}

// --- Status page fixtures ---------------------------------------------------

function buildStatus(overrides?: Partial<StatusResponse>): StatusResponse {
  return {
    status: "degraded",
    uptimeSeconds: 93_784,
    version: "abc1234",
    startedAt: "2026-07-16T12:00:00.000Z",
    current: {
      timestamp: "2026-07-17T12:00:00.000Z",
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
      { name: "openai", circuitState: "open", available: false },
    ],
    counters: {
      roomsCreatedToday: 12,
      hintsDeliveredToday: 4,
      interviewerInterventionsToday: 9,
      scorecardsGeneratedToday: 2,
      rateLimitRejectionsToday: 1,
    },
    history: [
      {
        bucketTs: "2026-07-17T11:58:00.000Z",
        activeRooms: 3,
        socketConnections: 5,
        executionsCompleted: 2,
        executionLatencyP50: 800,
        executionLatencyP95: 2000,
        heapUsedMB: 60.1,
        eventLoopLagMs: 1.2,
      },
      {
        bucketTs: "2026-07-17T11:59:00.000Z",
        activeRooms: 4,
        socketConnections: 7,
        executionsCompleted: 3,
        executionLatencyP50: 900,
        executionLatencyP95: 2200,
        heapUsedMB: 61.2,
        eventLoopLagMs: 1.4,
      },
    ],
    ...overrides,
  };
}

function mockStatus(response: StatusResponse) {
  server.use(http.get("/api/status", () => HttpResponse.json(response)));
}

async function renderReadyStatusPage(response: StatusResponse = buildStatus()) {
  mockStatus(response);
  const result = render(
    <MemoryRouter>
      <StatusPage />
    </MemoryRouter>,
  );
  await waitFor(() => {
    expect(screen.queryByText(/Loading status/i)).toBeNull();
    expect(screen.queryByText(/Unable to load status/i)).toBeNull();
  });
  return result;
}

/** Disclosure controls other than each chart's own "View as table". */
function serverDetailsToggles(): HTMLElement[] {
  const summaries = Array.from(document.querySelectorAll("summary")).filter(
    (summary) => !/view as table/i.test(summary.textContent ?? ""),
  );
  const buttons = Array.from(document.querySelectorAll('button[aria-expanded="false"]'));
  return [...summaries, ...buttons] as HTMLElement[];
}

// --- AC-F66 -----------------------------------------------------------------

describe("Status page names and server details (AC-F66)", () => {
  it.each([
    "Code runner",
    "AI hints",
    "AI interviewer",
  ])("shows the service name %s", async (name) => {
    await renderReadyStatusPage();

    const matches = screen.queryAllByText(name);
    expect(matches.length).toBeGreaterThan(0);
    expect(matches.some((element) => isVisible(element))).toBe(true);
  });

  it("doesn't show the raw dependency names outside the collapsed server details", async () => {
    await renderReadyStatusPage();

    for (const raw of ["judge0", "openai"]) {
      for (const element of screen.queryAllByText(new RegExp(raw, "i"))) {
        expect(element).not.toBeVisible();
      }
    }
  });

  it("keeps the server metric charts in a section that starts collapsed and opens", async () => {
    const user = userEvent.setup();
    await renderReadyStatusPage();

    for (const title of [/Heap used/i, /Event loop lag/i]) {
      for (const element of screen.queryAllByText(title)) {
        expect(element).not.toBeVisible();
      }
    }

    const toggles = serverDetailsToggles();
    expect(toggles.length).toBeGreaterThan(0);
    for (const toggle of toggles) {
      await user.click(toggle);
    }

    expect(screen.getByText(/Heap used/i)).toBeVisible();
    expect(screen.getByText(/Event loop lag/i)).toBeVisible();
  });

  it("still shows the friendly name when only the code runner is listed", async () => {
    await renderReadyStatusPage(
      buildStatus({ dependencies: [{ name: "judge0", circuitState: "open", available: false }] }),
    );

    expect(screen.queryAllByText("Code runner").some((element) => isVisible(element))).toBe(true);
    for (const element of screen.queryAllByText(/judge0/i)) {
      expect(element).not.toBeVisible();
    }
  });
});

function isVisible(element: HTMLElement): boolean {
  try {
    expect(element).toBeVisible();
    return true;
  } catch {
    return false;
  }
}

// --- AC-F78 -----------------------------------------------------------------

describe("Status page punctuation (AC-F78)", () => {
  const emptyStatus = buildStatus({
    status: "ok",
    current: { ...buildStatus().current, executionsToday: 0, executionLatency: null },
    history: [],
  });

  it("ends the empty latency sentence with a period instead of --", async () => {
    await renderReadyStatusPage(emptyStatus);

    expect(
      screen.getByText(/No executions recorded yet\.\s+Run some code to see latency here\./),
    ).toBeInTheDocument();
  });

  it("has no -- in any sentence on the page", async () => {
    const { container } = await renderReadyStatusPage(emptyStatus);

    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    const offenders: string[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent ?? "";
      if (/[a-z]/i.test(text) && text.includes("--")) {
        offenders.push(text);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("has no -- in the chart's default empty message", () => {
    render(
      <TimeSeriesChart
        title="Latency"
        unit="ms"
        timestamps={[]}
        series={[{ name: "p50", color: "var(--color-info)", points: [] }]}
      />,
    );

    expect(screen.getByText(/No data yet/)).toBeInTheDocument();
    expect(screen.getByText(/No data yet/).textContent).not.toContain("--");
  });
});

// --- AC-F85 and R-9 ---------------------------------------------------------

describe("Status chart labels (AC-F85, R-9)", () => {
  const timestamps = ["2026-07-17T11:58:00.000Z", "2026-07-17T11:59:00.000Z"];

  function renderChart() {
    return render(
      <TimeSeriesChart
        title="Latency"
        unit="ms"
        timestamps={timestamps}
        series={[
          { name: "p50", color: "var(--color-info)", points: [800, 900] },
          { name: "p95", color: "var(--color-warning)", points: [2000, 2200] },
        ]}
      />,
    );
  }

  /** Axis labels: the time labels and the y-axis value labels. */
  function axisLabels(container: HTMLElement): Element[] {
    return Array.from(container.querySelectorAll("*")).filter((element) => {
      if (element.closest("table") || element.children.length > 0) return false;
      const text = (element.textContent ?? "").trim();
      return /^\d{1,2}:\d{2}$/.test(text) || /^\d+(?:\.\d+)?(?:ms)?$/.test(text);
    });
  }

  it("sizes every axis label at 11px or more", () => {
    const { container } = renderChart();

    const labels = axisLabels(container);
    const texts = labels.map((element) => element.textContent?.trim() ?? "");
    expect(texts.filter((text) => /^\d{1,2}:\d{2}$/.test(text)).length).toBeGreaterThanOrEqual(2);
    expect(texts).toContain("0");
    for (const label of labels) {
      const size = effectiveFontSize(label);
      expect(size, `no font size class for "${label.textContent}"`).not.toBeNull();
      expect(size?.px ?? 0, `${size?.className} on "${label.textContent}"`).toBeGreaterThanOrEqual(
        11,
      );
    }
  });

  it("takes every axis label size from a font-size token, not an arbitrary value", () => {
    const { container } = renderChart();

    for (const label of axisLabels(container)) {
      const size = effectiveFontSize(label);
      expect(size?.isToken, `${size?.className} on "${label.textContent}"`).toBe(true);
    }
  });
});

// --- AC-F65 (Status half) and R-9 -------------------------------------------

describe("Status page tokens (AC-F65, R-9)", () => {
  it("uses only the app's color and corner radius tokens", async () => {
    const user = userEvent.setup();
    const { container } = await renderReadyStatusPage();
    for (const toggle of serverDetailsToggles()) {
      await user.click(toggle);
    }

    expect(findColorViolations(container)).toEqual([]);
    expect(findRadiusViolations(container)).toEqual([]);
  });
});

// --- AC-F67, AC-F86 and R-9 -------------------------------------------------

const LEGAL_PAGES: Array<{ name: string; Page: ComponentType }> = [
  { name: "Privacy", Page: PrivacyPage },
  { name: "Terms", Page: TermsPage },
];

function renderLegal(Page: ComponentType) {
  return render(
    <MemoryRouter>
      <Page />
    </MemoryRouter>,
  );
}

/** The max-width an element's class or style sets, in ch, or null. */
function maxWidthCh(element: HTMLElement): number | null {
  const inline = element.style.maxWidth.match(/^(\d+(?:\.\d+)?)ch$/);
  if (inline) return Number(inline[1]);
  for (const className of Array.from(element.classList)) {
    const arbitrary = className.match(/^max-w-\[(\d+(?:\.\d+)?)ch\]$/);
    if (arbitrary) return Number(arbitrary[1]);
    if (className === "max-w-prose") return 65;
    const escaped = className.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const rule = INDEX_CSS.match(
      new RegExp(`(?:@utility\\s+${escaped}|\\.${escaped})\\s*\\{([^}]*)\\}`),
    );
    const fromCss = rule?.[1]?.match(/max-width\s*:\s*(\d+(?:\.\d+)?)ch/);
    if (fromCss) return Number(fromCss[1]);
  }
  return null;
}

describe.each(LEGAL_PAGES)("$name page typography (AC-F67, AC-F86)", ({ Page }) => {
  it("makes every section heading 16px from a font-size token", () => {
    renderLegal(Page);

    const headings = screen.getAllByRole("heading", { level: 2 });
    expect(headings.length).toBeGreaterThan(0);
    for (const heading of headings) {
      const size = effectiveFontSize(heading);
      expect(size?.px, `${size?.className} on "${heading.textContent}"`).toBe(16);
      expect(size?.isToken, `${size?.className} on "${heading.textContent}"`).toBe(true);
    }
  });

  it("makes every section heading medium weight", () => {
    renderLegal(Page);

    for (const heading of screen.getAllByRole("heading", { level: 2 })) {
      expect(effectiveFontWeight(heading), heading.textContent ?? "").toBe(500);
    }
  });

  it("keeps the legal text at most 70 characters wide", () => {
    renderLegal(Page);

    const main = screen.getByRole("main");
    const textBlocks = Array.from(main.querySelectorAll("section p, section li")) as HTMLElement[];
    expect(textBlocks.length).toBeGreaterThan(0);
    for (const block of textBlocks) {
      let limit: number | null = null;
      let current: HTMLElement | null = block;
      while (current && limit === null) {
        limit = maxWidthCh(current);
        if (current === main) break;
        current = current.parentElement;
      }
      expect(limit, `no ch max-width above "${block.textContent?.slice(0, 40)}"`).not.toBeNull();
      expect(limit ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(70);
    }
  });
});
