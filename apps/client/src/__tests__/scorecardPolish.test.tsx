import { readFileSync } from "node:fs";
import path from "node:path";
import {
  type RoomState,
  type Scorecard,
  SocketEvents,
  type UserJoinedPayload,
} from "@codeshare/shared";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockSocket } from "./utils/mock-socket.ts";
import { problemLoadedAt, syncAt } from "./utils/roomOrderFixtures.ts";

// t15-scorecard: AC-F10 (the scorecard reopens after its dialog closes, from a "View
// scorecard" button in the AI tab), AC-F43 (no score when no test ran), AC-F44 (1-line
// summary at the top, a number next to each set of dots), AC-F62 (spinner next to
// "Compiling your scorecard..."), AC-F63 (duration text), AC-F64 ("you" for the candidate,
// "the candidate" for the interviewer, AI text unchanged) and AC-F65 with R-9 (the scorecard
// uses the app's radius, color and font-size tokens). Tested at the Solver page with the
// mock socket, the way the scorecard reaches people in a room.

const mocks = vi.hoisted(() => ({
  socket: null as unknown as ReturnType<typeof import("./utils/mock-socket.ts").createMockSocket>,
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("../hooks/useSocket.ts", () => ({
  useSocket: () => ({
    socket: mocks.socket,
    connected: mocks.socket.connected,
    connectionError: null,
  }),
}));
vi.mock("../providers/YjsProvider.tsx", () => ({
  YjsProvider: ({ children }: { children: ReactNode }) => children,
  useYjsContext: () => ({ doc: null, provider: null }),
}));
vi.mock("../lib/logger.ts", () => ({ getBrowserLogger: () => mocks.logger }));
vi.mock("../lib/testControls.ts", () => ({ getJoinAckDelayMs: () => 0 }));
vi.mock("y-monaco", () => ({ MonacoBinding: vi.fn(() => ({ destroy: vi.fn() })) }));
vi.mock("@monaco-editor/react", () => ({ default: () => <div data-testid="mock-editor" /> }));
vi.mock("../lib/monacoEnvironment.ts", () => ({}));
vi.mock("react-resizable-panels", () => import("./utils/mockResizablePanels.tsx"));

import { SolverPage } from "../pages/SolverPage.tsx";
import { NoticeProvider } from "../providers/NoticeProvider.tsx";
import { RoomProvider } from "../providers/RoomProvider.tsx";

mocks.socket = createMockSocket();

type Role = "interviewer" | "candidate";

const INDEX_CSS = readFileSync(path.resolve(__dirname, "../index.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

// AI-written text. It deliberately says "You" so AC-F64 can check it isn't rewritten.
const AI_SUMMARY = "You solved it cleanly but skipped the empty input.";
const AI_STRENGTH = "You named variables clearly";
const AI_IMPROVEMENT = "List edge cases before coding";
const AI_EVIDENCE = {
  complexity: "Stated O(n) time after a prompt",
  codeQuality: "Small helper functions",
  edgeCases: "You missed the empty list",
  communication: "Talked through the plan first",
};
const AI_TEXT = [AI_SUMMARY, AI_STRENGTH, AI_IMPROVEMENT, ...Object.values(AI_EVIDENCE)];

function buildScorecard(overrides: Partial<Scorecard> = {}): Scorecard {
  return {
    correctness: {
      score: 4,
      passed: 10,
      total: 10,
      runAttempts: 3,
      submitAttempts: 1,
      customTestsAdded: 2,
    },
    complexity: { score: 3, evidence: [AI_EVIDENCE.complexity] },
    codeQuality: { score: 2, evidence: [AI_EVIDENCE.codeQuality] },
    edgeCases: { score: 1, evidence: [AI_EVIDENCE.edgeCases] },
    communication: { score: 1, evidence: [AI_EVIDENCE.communication] },
    summary: AI_SUMMARY,
    strengths: [AI_STRENGTH],
    improvements: [AI_IMPROVEMENT],
    problemTitle: "Two Sum",
    durationMs: 252_000,
    generatedAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

function renderSolver() {
  return render(
    <MemoryRouter initialEntries={["/room/abc-xyz/session/solve"]}>
      <Routes>
        <Route
          path="/room/:roomCode/session/solve"
          element={
            <NoticeProvider>
              <RoomProvider>
                <SolverPage />
              </RoomProvider>
            </NoticeProvider>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
}

function interviewJoin(stateVersion: number, isOwn: boolean, role: Role): UserJoinedPayload {
  const token = isOwn ? "b".repeat(32) : "";
  return {
    userId: isOwn ? "user-1" : "user-2",
    displayName: isOwn ? "Alice" : "Bob",
    role,
    mode: "interview",
    reconnectToken: token,
    yjsToken: token,
    stateVersion,
    isImportEnabled: false,
  };
}

function interviewSync(stateVersion: number, ownRole: Role): RoomState {
  const partnerRole: Role = ownRole === "interviewer" ? "candidate" : "interviewer";
  return syncAt(stateVersion, {
    mode: "interview",
    problemId: "p1",
    users: [
      { id: "user-1", displayName: "Alice", role: ownRole, connected: true },
      { id: "user-2", displayName: "Bob", role: partnerRole, connected: true },
    ],
  });
}

/** This user joins an interview room as `role`, and the AI interviewer is on. */
function joinInterviewWithAi(role: Role) {
  const partnerRole: Role = role === "interviewer" ? "candidate" : "interviewer";
  act(() => {
    mocks.socket.trigger("connect");
    mocks.socket.trigger(SocketEvents.USER_JOINED, interviewJoin(1, true, role));
    mocks.socket.trigger(SocketEvents.USER_JOINED, interviewJoin(2, false, partnerRole));
    mocks.socket.trigger(SocketEvents.ROOM_SYNC, interviewSync(3, role));
    mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, problemLoadedAt(3, "p1"));
    mocks.socket.trigger(SocketEvents.INTERVIEWER_STATE, {
      enabled: true,
      phase: "coding",
      interventionsUsed: 0,
      interventionLimit: 5,
      transcript: [],
      stateVersion: 4,
    });
  });
}

/** The interview ends and the scorecard is being made. */
function wrapInterview() {
  act(() => {
    mocks.socket.trigger(SocketEvents.INTERVIEWER_STATE, {
      enabled: true,
      phase: "wrapped",
      interventionsUsed: 0,
      interventionLimit: 5,
      transcript: [],
      stateVersion: 5,
    });
    mocks.socket.trigger(SocketEvents.SCORECARD_PENDING);
  });
}

function sendScorecard(scorecard: Scorecard) {
  act(() => {
    mocks.socket.trigger(SocketEvents.SCORECARD_READY, scorecard);
  });
}

/** Join as `role`, end the interview and receive `scorecard`; returns its dialog. */
function openScorecard(role: Role, scorecard: Scorecard = buildScorecard()) {
  renderSolver();
  joinInterviewWithAi(role);
  wrapInterview();
  sendScorecard(scorecard);
  return scorecardDialog();
}

function scorecardDialog() {
  return screen.getByRole("dialog", { name: /scorecard/i });
}

function queryScorecardDialog() {
  return screen.queryByRole("dialog", { name: /scorecard/i });
}

function accessibleText(element: HTMLElement) {
  return (element.getAttribute("aria-label") ?? element.textContent ?? "").trim();
}

/** Brings the AI tab to the front, whatever element the tab is. */
async function openAiTab(user: ReturnType<typeof userEvent.setup>) {
  const tab = [...screen.queryAllByRole("tab"), ...screen.queryAllByRole("button")].find(
    (element) => /^AI interviewer\b/.test(accessibleText(element)),
  );
  expect(tab).toBeDefined();
  await user.click(tab as HTMLElement);
}

const DIMENSIONS = [
  { label: "Correctness", score: 4 },
  { label: "Complexity analysis", score: 3 },
  { label: "Code quality", score: 2 },
  { label: "Edge cases", score: 1 },
  { label: "Communication", score: 1 },
] as const;

const SCORE_NUMBER = /\b([0-4])\/4\b/;

/** The smallest ancestor of a dimension label that holds a visible "n/4" number. */
function scoreNumberFor(dialog: HTMLElement, label: string): string | null {
  const labelElement = within(dialog).getByText(label);
  let current: HTMLElement | null = labelElement;
  while (current && current !== dialog.parentElement) {
    const match = (current.textContent ?? "").match(SCORE_NUMBER);
    if (match) {
      const others = DIMENSIONS.filter((d) => d.label !== label).some((d) =>
        (current?.textContent ?? "").includes(d.label),
      );
      return others ? null : match[0];
    }
    current = current.parentElement;
  }
  return null;
}

/** Elements whose whole text is a score number such as "3/4". */
function scoreNumbers(dialog: HTMLElement) {
  return within(dialog).queryAllByText(/^\s*[0-4]\s*\/\s*4\s*$/);
}

beforeEach(() => {
  sessionStorage.setItem("displayName", "Alice");
});

afterEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  mocks.socket.reset();
});

describe("AC-F10: the scorecard stays available after its dialog closes", () => {
  it('offers "View scorecard" in the AI tab after Done, and it reopens the same scorecard', async () => {
    const user = userEvent.setup();
    renderSolver();
    joinInterviewWithAi("interviewer");
    // Before the interview ends there is nothing to view.
    expect(screen.queryByRole("button", { name: /view scorecard/i })).not.toBeInTheDocument();

    wrapInterview();
    sendScorecard(buildScorecard());
    await user.click(within(scorecardDialog()).getByRole("button", { name: "Done" }));
    expect(queryScorecardDialog()).not.toBeInTheDocument();

    await openAiTab(user);
    await user.click(screen.getByRole("button", { name: /view scorecard/i }));

    const reopened = scorecardDialog();
    expect(reopened).toHaveTextContent("Two Sum");
    expect(reopened).toHaveTextContent(AI_SUMMARY);
  });

  it("reopens after Escape closes the dialog, as often as needed", async () => {
    const user = userEvent.setup();
    openScorecard("interviewer");

    for (let round = 0; round < 2; round += 1) {
      await user.keyboard("{Escape}");
      expect(queryScorecardDialog()).not.toBeInTheDocument();
      await openAiTab(user);
      await user.click(screen.getByRole("button", { name: /view scorecard/i }));
      expect(scorecardDialog()).toHaveTextContent(AI_SUMMARY);
    }
  });

  it("gives the candidate the View scorecard button too", async () => {
    const user = userEvent.setup();
    openScorecard("candidate");

    await user.click(within(scorecardDialog()).getByRole("button", { name: "Done" }));
    await openAiTab(user);
    await user.click(screen.getByRole("button", { name: /view scorecard/i }));

    expect(scorecardDialog()).toHaveTextContent("Two Sum");
  });

  it("doesn't reopen on its own when the same scorecard is sent again, but can still be viewed", async () => {
    const user = userEvent.setup();
    openScorecard("interviewer");
    await user.click(within(scorecardDialog()).getByRole("button", { name: "Done" }));

    sendScorecard(buildScorecard());
    expect(queryScorecardDialog()).not.toBeInTheDocument();

    await openAiTab(user);
    await user.click(screen.getByRole("button", { name: /view scorecard/i }));
    expect(scorecardDialog()).toHaveTextContent(AI_SUMMARY);
  });

  it("shows the newest scorecard when a later one arrives", async () => {
    const user = userEvent.setup();
    openScorecard("interviewer");
    await user.click(within(scorecardDialog()).getByRole("button", { name: "Done" }));

    sendScorecard(
      buildScorecard({
        problemTitle: "Contains Duplicate",
        generatedAt: "2026-12-01T11:00:00.000Z",
      }),
    );
    await user.click(within(scorecardDialog()).getByRole("button", { name: "Done" }));
    await openAiTab(user);
    await user.click(screen.getByRole("button", { name: /view scorecard/i }));

    expect(scorecardDialog()).toHaveTextContent("Contains Duplicate");
  });
});

describe("AC-F43: Correctness when no test ran", () => {
  it('shows "Not scored: the code never ran" in place of a Correctness score', () => {
    const dialog = openScorecard(
      "interviewer",
      buildScorecard({
        correctness: {
          score: 1,
          passed: 0,
          total: 0,
          runAttempts: 0,
          submitAttempts: 0,
          customTestsAdded: 0,
        },
      }),
    );

    expect(within(dialog).getByText(/Not scored: the code never ran/)).toBeInTheDocument();
    // Only the 4 other dimensions carry a score.
    expect(within(dialog).queryAllByRole("img", { name: /out of 4/i })).toHaveLength(4);
    expect(scoreNumbers(dialog)).toHaveLength(4);
  });

  it("scores Correctness normally when tests ran and none passed", () => {
    const dialog = openScorecard(
      "interviewer",
      buildScorecard({
        correctness: {
          score: 1,
          passed: 0,
          total: 5,
          runAttempts: 2,
          submitAttempts: 1,
          customTestsAdded: 0,
        },
      }),
    );

    expect(within(dialog).queryByText(/Not scored/i)).not.toBeInTheDocument();
    expect(scoreNumberFor(dialog, "Correctness")).toBe("1/4");
  });
});

describe("AC-F44: summary at the top and a number next to each set of dots", () => {
  it("shows the summary above the first score", () => {
    const dialog = openScorecard("interviewer");

    const summary = within(dialog).getByText(AI_SUMMARY);
    const firstScore = within(dialog).getByText("Correctness");
    expect(
      summary.compareDocumentPosition(firstScore) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // The summary shows once, not also at the bottom.
    expect(within(dialog).getAllByText(AI_SUMMARY)).toHaveLength(1);
  });

  it.each(DIMENSIONS)("shows $label's score as visible text $score/4", ({ label, score }) => {
    const dialog = openScorecard("interviewer");

    expect(scoreNumberFor(dialog, label)).toBe(`${score}/4`);
  });

  it("has exactly 1 number per set of dots", () => {
    const dialog = openScorecard("interviewer");

    const dots = within(dialog).queryAllByRole("img", { name: /out of 4/i });
    expect(dots).toHaveLength(5);
    expect(scoreNumbers(dialog)).toHaveLength(5);
  });
});

describe('AC-F62: spinner next to "Compiling your scorecard..."', () => {
  it.each(["interviewer", "candidate"] as const)("shows a spinner to the %s", (role) => {
    renderSolver();
    joinInterviewWithAi(role);
    wrapInterview();

    const text = screen.getByText(/Compiling .*scorecard/i);
    const container = text.parentElement as HTMLElement;
    const spinner = [text, ...Array.from(container.querySelectorAll("*"))].find((element) =>
      element.classList.contains("animate-spin"),
    );
    expect(spinner).toBeDefined();
  });

  it("removes the spinner once the scorecard arrives", () => {
    renderSolver();
    joinInterviewWithAi("interviewer");
    wrapInterview();
    expect(document.querySelector(".animate-spin")).not.toBeNull();

    sendScorecard(buildScorecard());

    expect(screen.queryByText(/Compiling .*scorecard/i)).not.toBeInTheDocument();
  });
});

describe("AC-F63: interview duration text", () => {
  it.each([
    [0, "under 1 min"],
    [42_000, "under 1 min"],
    [59_000, "under 1 min"],
    [252_000, "4 min 12 s"],
    [252_400, "4 min 12 s"],
    [905_000, "15 min 5 s"],
  ])("shows %i ms as %s", (durationMs, expected) => {
    const dialog = openScorecard("interviewer", buildScorecard({ durationMs }));

    expect(dialog.textContent).toContain(expected);
    expect(dialog.textContent).not.toMatch(/\b0 min\b/);
  });
});

/** The dialog's own text, with every AI-written string removed. */
function ownLabelText(dialog: HTMLElement) {
  let text = dialog.textContent ?? "";
  for (const aiText of AI_TEXT) {
    text = text.split(aiText).join(" ");
  }
  return text;
}

describe('AC-F64: "you" for the candidate, "the candidate" for the interviewer', () => {
  it('says "you" in the candidate\'s view and never "the candidate"', () => {
    const dialog = openScorecard("candidate");

    const labels = ownLabelText(dialog);
    expect(labels).toMatch(/\byou(r)?\b/i);
    expect(labels).not.toMatch(/\bthe candidate\b/i);
  });

  it('says "the candidate" in the interviewer\'s view and never "you"', () => {
    const dialog = openScorecard("interviewer");

    const labels = ownLabelText(dialog);
    expect(labels).toMatch(/\bthe candidate\b/i);
    expect(labels).not.toMatch(/\byou(r|rs)?\b/i);
  });

  it.each([
    "interviewer",
    "candidate",
  ] as const)("keeps the AI's text unchanged for the %s", (role) => {
    const dialog = openScorecard(role);

    for (const aiText of AI_TEXT) {
      expect(dialog.textContent).toContain(aiText);
    }
    // Labels are role-specific, so the 2 views differ outside the AI text.
    const labels = ownLabelText(dialog);
    expect(labels).toMatch(role === "candidate" ? /\byou(r)?\b/i : /\bthe candidate\b/i);
  });
});

// --- AC-F65 and R-9 -----------------------------------------------------------

const COLOR_LITERAL = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb)\(/i;
const COLOR_ATTRIBUTES = ["style", "fill", "stroke", "stop-color", "color", "class"];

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

/** Font sizes written as raw lengths, such as text-[10px], in place of a token. */
function findFontSizeViolations(root: Element): string[] {
  const violations: string[] = [];
  for (const element of [root, ...Array.from(root.querySelectorAll("*"))]) {
    for (const className of Array.from(element.classList)) {
      if (/^text-\[(?:length:)?\d+(?:\.\d+)?(?:px|rem|em)\]$/.test(className)) {
        violations.push(className);
      }
    }
  }
  return violations;
}

describe("AC-F65 and R-9: the scorecard uses the app's tokens", () => {
  it.each([
    "interviewer",
    "candidate",
  ] as const)("uses only radius, color and font-size tokens in the %s's scorecard", (role) => {
    const dialog = openScorecard(
      role,
      buildScorecard({
        correctness: {
          score: 1,
          passed: 0,
          total: 0,
          runAttempts: 0,
          submitAttempts: 0,
          customTestsAdded: 0,
        },
      }),
    );

    expect(findRadiusViolations(dialog)).toEqual([]);
    expect(findColorViolations(dialog)).toEqual([]);
    expect(findFontSizeViolations(dialog)).toEqual([]);
  });
});

it.each([
  { problemCount: 0 },
  { communication: { score: 0, evidence: [] } },
])("rejects malformed scorecard events and ends the pending state: %j", (invalid) => {
  renderSolver();
  joinInterviewWithAi("candidate");
  wrapInterview();
  expect(screen.getByText(/Compiling .*scorecard/i)).toBeVisible();
  sendScorecard(buildScorecard(invalid));
  expect(queryScorecardDialog()).toBeNull();
  expect(screen.queryByText(/Compiling .*scorecard/i)).toBeNull();
  expect(screen.getByRole("alert")).toHaveTextContent("The scorecard couldn't be shown.");
  expect(mocks.logger.warn).toHaveBeenCalledWith(
    expect.objectContaining({
      context: { socket_event: SocketEvents.SCORECARD_READY },
    }),
  );
});

it("returns focus to View scorecard after automatic and manual opens", async () => {
  const user = userEvent.setup();
  openScorecard("candidate");
  await user.click(within(scorecardDialog()).getByRole("button", { name: "Done" }));
  const view = screen.getByRole("button", { name: "View scorecard" });
  expect(view).toHaveFocus();
  await user.click(view);
  await user.keyboard("{Escape}");
  expect(view).toHaveFocus();
});
