import {
  type InterviewerMessage,
  type RoomState,
  SocketEvents,
  type UserJoinedPayload,
} from "@codeshare/shared";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockSocket } from "./utils/mock-socket.ts";
import { problemLoadedAt, syncAt } from "./utils/roomOrderFixtures.ts";

// t16-interview-chat: AC-F39 (the AI chat has its own column next to the results at 768px
// and wider, and is 1 of the Solver tabs below that), AC-F41 (each message shows the author
// name the server set, the human interviewer has no chat input), AC-F61 (the AI tab's
// empty state addresses the viewer's role) and AC-F76 (after a problem change, only the
// current problem's messages show, under "Earlier messages hidden"). R-3: a late joiner
// sees the same filtered chat from room state. R-11: author names render as text.
// Tested at the Solver page with the mock socket and a mocked matchMedia, as the spec's
// "How each kind of criterion is tested" section says.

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
vi.mock("react-resizable-panels", () => ({
  Panel: ({ children, ...props }: { children: ReactNode; [key: string]: unknown }) => (
    <div data-testid={`panel-${props.id ?? "unknown"}`}>{children}</div>
  ),
  Group: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Separator: ({ id }: { id?: string }) => <div data-testid={id ?? "resize-handle"} />,
}));

import { SolverPage } from "../pages/SolverPage.tsx";
import { NoticeProvider } from "../providers/NoticeProvider.tsx";
import { RoomProvider } from "../providers/RoomProvider.tsx";

mocks.socket = createMockSocket();

type Role = "interviewer" | "candidate";

const PHONE_WIDTH = 375;
const BELOW_BREAKPOINT = 767;
const BREAKPOINT = 768;
const DESKTOP_WIDTH = 1280;

// ---------------------------------------------------------------------------
// matchMedia mock that evaluates width queries against a simulated viewport and
// notifies listeners when the viewport changes.

let viewportWidth = DESKTOP_WIDTH;
const mediaLists = new Set<{ query: string; notify: () => void }>();

function toPx(value: string, unit: string): number {
  const n = Number(value);
  return unit === "px" ? n : n * 16;
}

function evaluateCondition(condition: string, width: number): boolean {
  const c = condition.trim().toLowerCase();
  if (c === "" || c === "screen" || c === "all" || c === "only screen") return true;
  const m = /^\((min|max)-width\s*:\s*([\d.]+)(px|em|rem)\)$/.exec(c);
  if (m) {
    const px = toPx(m[2] ?? "0", m[3] ?? "px");
    return m[1] === "min" ? width >= px : width <= px;
  }
  const range = /^\(width\s*(<=|>=|<|>)\s*([\d.]+)(px|em|rem)\)$/.exec(c);
  if (range) {
    const px = toPx(range[2] ?? "0", range[3] ?? "px");
    switch (range[1]) {
      case "<":
        return width < px;
      case "<=":
        return width <= px;
      case ">":
        return width > px;
      default:
        return width >= px;
    }
  }
  return false;
}

function evaluateQuery(query: string, width: number): boolean {
  return query.split(",").some((part) => {
    let p = part.trim().toLowerCase();
    let negate = false;
    if (p.startsWith("not ")) {
      negate = true;
      p = p.slice(4);
    }
    const result = p.split(/\s+and\s+/).every((condition) => evaluateCondition(condition, width));
    return negate ? !result : result;
  });
}

type MediaListener = (event: { matches: boolean; media: string }) => void;

function installMatchMedia(): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => {
      const listeners = new Set<MediaListener>();
      const list = {
        get matches() {
          return evaluateQuery(query, viewportWidth);
        },
        media: query,
        onchange: null as MediaListener | null,
        addEventListener: (_type: string, listener: MediaListener) => listeners.add(listener),
        removeEventListener: (_type: string, listener: MediaListener) => listeners.delete(listener),
        addListener: (listener: MediaListener) => listeners.add(listener),
        removeListener: (listener: MediaListener) => listeners.delete(listener),
        dispatchEvent: () => false,
      };
      mediaLists.add({
        query,
        notify: () => {
          const event = { matches: list.matches, media: query };
          for (const listener of listeners) listener(event);
          list.onchange?.(event);
        },
      });
      return list;
    }),
  );
}

function setViewportWidth(width: number): void {
  viewportWidth = width;
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
}

function resizeTo(width: number): void {
  act(() => {
    setViewportWidth(width);
    for (const list of mediaLists) list.notify();
    window.dispatchEvent(new Event("resize"));
  });
}

// ---------------------------------------------------------------------------
// Room helpers

const AI_NAME = "AI coach";

function chatMessage(overrides: Partial<InterviewerMessage> & { id: string }): InterviewerMessage {
  return {
    role: "interviewer",
    text: `Message ${overrides.id}`,
    timestamp: "2026-12-01T10:00:00.000Z",
    authorName: AI_NAME,
    problemId: "p1",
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

function interviewSync(stateVersion: number, ownRole: Role, problemId: string): RoomState {
  const partnerRole: Role = ownRole === "interviewer" ? "candidate" : "interviewer";
  return syncAt(stateVersion, {
    mode: "interview",
    problemId,
    users: [
      { id: "user-1", displayName: "Alice", role: ownRole, connected: true },
      { id: "user-2", displayName: "Bob", role: partnerRole, connected: true },
    ],
  });
}

interface JoinOptions {
  role: Role;
  problemId?: string;
  aiEnabled?: boolean;
  transcript?: InterviewerMessage[];
}

/** This user (Alice) joins an interview room with Bob. Returns the next free state version. */
function joinInterview({
  role,
  problemId = "p1",
  aiEnabled = true,
  transcript = [],
}: JoinOptions): number {
  const partnerRole: Role = role === "interviewer" ? "candidate" : "interviewer";
  act(() => {
    mocks.socket.trigger("connect");
    mocks.socket.trigger(SocketEvents.USER_JOINED, interviewJoin(1, true, role));
    mocks.socket.trigger(SocketEvents.USER_JOINED, interviewJoin(2, false, partnerRole));
    mocks.socket.trigger(SocketEvents.ROOM_SYNC, interviewSync(3, role, problemId));
    mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, problemLoadedAt(3, problemId));
    if (aiEnabled) {
      mocks.socket.trigger(SocketEvents.INTERVIEWER_STATE, {
        enabled: true,
        phase: "coding",
        interventionsUsed: 0,
        interventionLimit: 5,
        transcript,
        stateVersion: 4,
      });
    }
  });
  return 5;
}

/** Bob switches the room to another problem. */
function switchProblem(stateVersion: number, problemId: string) {
  act(() => {
    mocks.socket.trigger(SocketEvents.PROBLEM_LOADED, {
      ...problemLoadedAt(stateVersion, problemId),
      pickedBy: "Bob",
      isSwitch: true,
      isEditorReset: true,
    });
  });
}

function startRun(stateVersion: number) {
  act(() => {
    mocks.socket.trigger(SocketEvents.EXECUTION_STARTED, {
      executionType: "run",
      startedBy: "Alice",
      executionStaleInMs: 30_000,
      stateVersion,
    });
  });
}

function finishRun(stateVersion: number) {
  act(() => {
    mocks.socket.trigger(SocketEvents.EXECUTION_RESULT, {
      type: "run",
      passed: 1,
      total: 1,
      cases: [{ index: 0, passed: true, elapsedMs: 5 }],
      userStdout: "",
      stateVersion,
    });
  });
}

function accessibleText(element: HTMLElement) {
  return (element.getAttribute("aria-label") ?? element.textContent ?? "").trim();
}

function findAiTab(): HTMLElement | undefined {
  return [...screen.queryAllByRole("tab"), ...screen.queryAllByRole("button")].find((element) =>
    /^AI interviewer/.test(accessibleText(element)),
  );
}

/** Below 768px the chat is 1 of the Solver tabs: bring it to the front. */
async function openAiTab(user: ReturnType<typeof userEvent.setup>) {
  const tab = findAiTab();
  expect(tab, "an AI interviewer tab").toBeDefined();
  await user.click(tab as HTMLElement);
}

/** True when an element with exactly this text is in the page and not hidden. */
function isShown(text: string): boolean {
  const element = screen.queryByText(text);
  if (!element) return false;
  try {
    expect(element).toBeVisible();
    return true;
  } catch {
    return false;
  }
}

beforeEach(() => {
  sessionStorage.setItem("displayName", "Alice");
  mediaLists.clear();
  setViewportWidth(DESKTOP_WIDTH);
  installMatchMedia();
});

afterEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  mocks.socket.reset();
  mediaLists.clear();
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// AC-F39

describe("AC-F39: the AI chat has its own column at 768px and wider", () => {
  const transcript = [chatMessage({ id: "m1", text: "Walk me through your approach." })];

  it.each([
    ["desktop", DESKTOP_WIDTH],
    ["exactly 768px", BREAKPOINT],
  ])("keeps the chat visible next to the results while code runs (%s)", (_label, width) => {
    setViewportWidth(width);
    renderSolver();
    const version = joinInterview({ role: "candidate", transcript });

    startRun(version);

    expect(screen.getByTestId("execution-running-state")).toBeVisible();
    expect(isShown("Walk me through your approach.")).toBe(true);
  });

  it.each([
    ["desktop", DESKTOP_WIDTH],
    ["exactly 768px", BREAKPOINT],
  ])("keeps the chat visible next to the results once they show (%s)", (_label, width) => {
    setViewportWidth(width);
    renderSolver();
    const version = joinInterview({ role: "interviewer", transcript });

    startRun(version);
    finishRun(version + 1);

    expect(screen.getByTestId("results-panel")).toBeVisible();
    expect(isShown("Walk me through your approach.")).toBe(true);
  });

  it("moves the chat into a Solver tab when the window narrows below 768px", async () => {
    const user = userEvent.setup();
    renderSolver();
    const version = joinInterview({ role: "candidate", transcript });
    startRun(version);
    finishRun(version + 1);
    expect(isShown("Walk me through your approach.")).toBe(true);
    expect(screen.getByTestId("results-panel")).toBeVisible();

    resizeTo(BELOW_BREAKPOINT);

    // Results and chat now share 1 tabbed panel, so only 1 of them shows at a time.
    await user.click(
      [...screen.queryAllByRole("tab"), ...screen.queryAllByRole("button")].find((element) =>
        /^Results/.test(accessibleText(element)),
      ) as HTMLElement,
    );
    expect(screen.getByTestId("results-panel")).toBeVisible();
    expect(isShown("Walk me through your approach.")).toBe(false);

    await openAiTab(user);
    expect(isShown("Walk me through your approach.")).toBe(true);
  });

  it("gives the chat its own column again when the window widens to 768px", async () => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    const version = joinInterview({ role: "candidate", transcript });

    startRun(version);
    // Below 768px the run brings Results to the front and the chat waits in its tab.
    expect(screen.getByTestId("execution-running-state")).toBeVisible();
    expect(isShown("Walk me through your approach.")).toBe(false);
    await openAiTab(user);
    expect(isShown("Walk me through your approach.")).toBe(true);

    finishRun(version + 1);
    resizeTo(BREAKPOINT);

    expect(isShown("Walk me through your approach.")).toBe(true);
    // A new run at this width shows Results without hiding the chat.
    startRun(version + 2);
    expect(screen.getByTestId("execution-running-state")).toBeVisible();
    expect(isShown("Walk me through your approach.")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// AC-F41 and R-11

/** The smallest element that holds `text` and also any of `others`' texts is too big. */
function messageBubble(text: string, others: string[]): HTMLElement {
  const textElement = screen.getByText(text);
  let current: HTMLElement = textElement;
  while (current.parentElement) {
    const parent: HTMLElement = current.parentElement;
    if (others.some((other) => (parent.textContent ?? "").includes(other))) break;
    current = parent;
  }
  return current;
}

describe("AC-F41: every chat message shows its author's name", () => {
  it("shows the author name the server set on each message", async () => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    const texts = ["What is the time complexity?", "Linear, with a hash map.", "Why a hash map?"];
    joinInterview({
      role: "candidate",
      transcript: [
        chatMessage({ id: "m1", text: texts[0] as string, authorName: AI_NAME }),
        chatMessage({ id: "m2", role: "user", text: texts[1] as string, authorName: "Alice" }),
        chatMessage({ id: "m3", text: texts[2] as string, authorName: "Interview helper" }),
      ],
    });
    await openAiTab(user);

    const first = messageBubble(texts[0] as string, [texts[1] as string, texts[2] as string]);
    const second = messageBubble(texts[1] as string, [texts[0] as string, texts[2] as string]);
    const third = messageBubble(texts[2] as string, [texts[0] as string, texts[1] as string]);
    expect(first).toHaveTextContent(AI_NAME);
    expect(second).toHaveTextContent("Alice");
    expect(third).toHaveTextContent("Interview helper");
  });

  it("shows the author of a message that arrives during the interview", async () => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    joinInterview({
      role: "interviewer",
      transcript: [chatMessage({ id: "m1", text: "Start with a brute force idea." })],
    });
    await openAiTab(user);

    act(() => {
      mocks.socket.trigger(
        SocketEvents.INTERVIEWER_MESSAGE,
        chatMessage({ id: "m2", role: "user", text: "Nested loops first.", authorName: "Bob" }),
      );
    });

    expect(
      messageBubble("Nested loops first.", ["Start with a brute force idea."]),
    ).toHaveTextContent("Bob");
  });

  it("renders author names as text, never as HTML (R-11)", async () => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    const { container } = renderSolver();
    joinInterview({
      role: "interviewer",
      transcript: [
        chatMessage({
          id: "m1",
          role: "user",
          text: "Here is my plan.",
          authorName: '<img src="x" data-injected="1">',
        }),
        chatMessage({ id: "m2", text: "Go on.", authorName: "<b>Eve</b>" }),
      ],
    });
    await openAiTab(user);

    expect(messageBubble("Here is my plan.", ["Go on."])).toHaveTextContent(
      '<img src="x" data-injected="1">',
    );
    expect(messageBubble("Go on.", ["Here is my plan."])).toHaveTextContent("<b>Eve</b>");
    expect(container.querySelector("[data-injected]")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
  });

  it("doesn't show a message that has no author name", async () => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    joinInterview({
      role: "candidate",
      transcript: [
        chatMessage({ id: "m1", text: "Tell me about edge cases.", authorName: AI_NAME }),
      ],
    });
    await openAiTab(user);

    const { authorName: _omit, ...withoutAuthor } = chatMessage({
      id: "m2",
      text: "A message nobody wrote.",
    });
    act(() => {
      mocks.socket.trigger(SocketEvents.INTERVIEWER_MESSAGE, withoutAuthor);
    });

    expect(screen.queryByText("A message nobody wrote.")).toBeNull();
    expect(messageBubble("Tell me about edge cases.", [])).toHaveTextContent(AI_NAME);
  });
});

describe("AC-F41: the chat input is hidden for the human interviewer", () => {
  it("shows the interviewer the conversation without an input or send button", async () => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    joinInterview({
      role: "interviewer",
      transcript: [
        chatMessage({ id: "m1", text: "How would you test this?" }),
        chatMessage({ id: "m2", role: "user", text: "Empty input first.", authorName: "Bob" }),
      ],
    });
    await openAiTab(user);

    expect(isShown("How would you test this?")).toBe(true);
    expect(isShown("Empty input first.")).toBe(true);
    expect(screen.queryByTestId("interviewer-input")).toBeNull();
    expect(screen.queryByRole("button", { name: "Send message" })).toBeNull();
    expect(screen.queryByPlaceholderText(/explain your thinking/i)).toBeNull();
  });

  it("keeps the input hidden for the interviewer at desktop width too", () => {
    setViewportWidth(DESKTOP_WIDTH);
    renderSolver();
    joinInterview({
      role: "interviewer",
      transcript: [chatMessage({ id: "m1", text: "Any questions before you start?" })],
    });

    expect(isShown("Any questions before you start?")).toBe(true);
    expect(screen.queryByTestId("interviewer-input")).toBeNull();
    expect(screen.queryByRole("button", { name: "Send message" })).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// AC-F61

/** Elements in the AI tab whose own text mentions the candidate. */
function candidateMentions(): HTMLElement[] {
  return screen
    .queryAllByText(/\bcandidate/i)
    .filter((element) => element.closest("button") === null && element.closest("[title]") === null);
}

describe("AC-F61: the AI tab's empty state addresses each role", () => {
  it("speaks to the interviewer about the candidate, not about the interviewer's own code", async () => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    joinInterview({ role: "interviewer", aiEnabled: false });
    await openAiTab(user);

    expect(candidateMentions().length).toBeGreaterThan(0);
    expect(screen.queryByText(/\byour code\b/i)).toBeNull();
    expect(screen.queryByText(/\bscores your interview\b/i)).toBeNull();
  });

  it("shows the candidate different text that speaks to them", async () => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    const first = renderSolver();
    joinInterview({ role: "interviewer", aiEnabled: false });
    await openAiTab(user);
    const interviewerTexts = candidateMentions().map((element) => element.textContent ?? "");
    expect(interviewerTexts.length).toBeGreaterThan(0);

    first.unmount();
    mocks.socket.reset();
    mediaLists.clear();

    renderSolver();
    joinInterview({ role: "candidate", aiEnabled: false });
    await openAiTab(user);

    for (const text of interviewerTexts) {
      expect(screen.queryByText(text)).toBeNull();
    }
    expect(candidateMentions()).toHaveLength(0);
    expect(screen.getAllByText(/\byou(r)?\b/i).length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// AC-F76 and R-3

const HIDDEN_LINE = "Earlier messages hidden";

function expectBefore(first: HTMLElement, second: HTMLElement) {
  expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
}

describe("AC-F76: after a problem change only the current problem's messages show", () => {
  const p1Messages = [
    chatMessage({ id: "a1", text: "How would you solve problem one?", problemId: "p1" }),
    chatMessage({
      id: "a2",
      role: "user",
      text: "Sort it first.",
      authorName: "Alice",
      problemId: "p1",
    }),
  ];

  it("hides the earlier problem's messages under the line after a switch", async () => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    const version = joinInterview({ role: "candidate", problemId: "p1", transcript: p1Messages });
    await openAiTab(user);
    expect(isShown("How would you solve problem one?")).toBe(true);
    expect(screen.queryByText(HIDDEN_LINE)).toBeNull();

    switchProblem(version, "p2");
    await openAiTab(user);
    act(() => {
      mocks.socket.trigger(
        SocketEvents.INTERVIEWER_MESSAGE,
        chatMessage({ id: "b1", text: "New problem: what changes?", problemId: "p2" }),
      );
    });

    expect(screen.queryByText("How would you solve problem one?")).toBeNull();
    expect(screen.queryByText("Sort it first.")).toBeNull();
    const line = screen.getByText(HIDDEN_LINE);
    const current = screen.getByText("New problem: what changes?");
    expect(line).toBeVisible();
    expect(current).toBeVisible();
    expectBefore(line, current);
  });

  it("shows the line right after a switch, before any message for the new problem", async () => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    const version = joinInterview({ role: "interviewer", problemId: "p1", transcript: p1Messages });

    switchProblem(version, "p2");
    await openAiTab(user);

    expect(screen.queryByText("How would you solve problem one?")).toBeNull();
    expect(screen.queryByText("Sort it first.")).toBeNull();
    expect(screen.getByText(HIDDEN_LINE)).toBeVisible();
  });

  it("filters the full transcript the server sends after the switch", async () => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    const version = joinInterview({ role: "candidate", problemId: "p1", transcript: p1Messages });

    switchProblem(version, "p2");
    act(() => {
      mocks.socket.trigger(SocketEvents.INTERVIEWER_STATE, {
        enabled: true,
        phase: "coding",
        interventionsUsed: 1,
        interventionLimit: 5,
        transcript: [
          ...p1Messages,
          chatMessage({ id: "b1", text: "Which data structure now?", problemId: "p2" }),
        ],
        stateVersion: version + 1,
      });
    });
    await openAiTab(user);

    expect(screen.queryByText("How would you solve problem one?")).toBeNull();
    expect(screen.queryByText("Sort it first.")).toBeNull();
    expectBefore(screen.getByText(HIDDEN_LINE), screen.getByText("Which data structure now?"));
  });

  it("shows a late joiner the same filtered chat from room state (R-3)", async () => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    joinInterview({
      role: "candidate",
      problemId: "p2",
      transcript: [
        ...p1Messages,
        chatMessage({ id: "b1", text: "Which data structure now?", problemId: "p2" }),
      ],
    });
    await openAiTab(user);

    expect(screen.queryByText("How would you solve problem one?")).toBeNull();
    expect(screen.queryByText("Sort it first.")).toBeNull();
    const line = screen.getByText(HIDDEN_LINE);
    expect(line).toBeVisible();
    expectBefore(line, screen.getByText("Which data structure now?"));
  });

  it("keeps the whole transcript, so switching back shows that problem's messages again", async () => {
    const user = userEvent.setup();
    setViewportWidth(PHONE_WIDTH);
    renderSolver();
    const version = joinInterview({ role: "candidate", problemId: "p1", transcript: p1Messages });

    switchProblem(version, "p2");
    act(() => {
      mocks.socket.trigger(
        SocketEvents.INTERVIEWER_MESSAGE,
        chatMessage({ id: "b1", text: "Which data structure now?", problemId: "p2" }),
      );
    });
    await openAiTab(user);
    expect(screen.queryByText("How would you solve problem one?")).toBeNull();

    switchProblem(version + 1, "p1");
    await openAiTab(user);

    expect(isShown("How would you solve problem one?")).toBe(true);
    expect(isShown("Sort it first.")).toBe(true);
    expect(screen.queryByText("Which data structure now?")).toBeNull();
  });
});
