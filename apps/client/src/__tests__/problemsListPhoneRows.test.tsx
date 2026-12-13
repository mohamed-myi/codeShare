import type { ProblemListItem } from "@codeshare/shared";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Edge cases for the phone rows and the sticky Filters panel (task b05-problems-list,
// AC-L8a and AC-L14). The real layout is checked in e2e/tests/83-problems-list-layout.spec.ts.

const mockProblems = vi.hoisted(() => ({
  problems: [] as ProblemListItem[],
  loading: false,
  error: null as string | null,
}));

const mockRoomState = vi.hoisted(() => ({
  state: {
    mode: "collaboration",
    users: [{ id: "user-1", displayName: "Alice", role: "peer", connected: true }],
    currentUserId: "user-1" as string | null,
    problemId: null as string | null,
    executionInProgress: false,
    isHintStreaming: false,
    isImportEnabled: true,
    importStatus: null,
  },
  dispatch: vi.fn(),
}));

vi.mock("../hooks/useRoom.ts", () => ({ useRoom: () => mockRoomState }));
vi.mock("../hooks/useSocket.ts", () => ({
  useSocket: () => ({ socket: { emit: vi.fn() }, connected: true }),
}));
vi.mock("../hooks/useProblems.ts", () => ({ useProblems: () => mockProblems }));
vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual<typeof import("react-router-dom")>("react-router-dom");
  return { ...actual, useNavigate: () => vi.fn(), useParams: () => ({ roomCode: "abc-xyz" }) };
});

import { ProblemsPage } from "../pages/ProblemsPage.tsx";

const PROBLEMS: ProblemListItem[] = [
  { id: "1", slug: "two-sum", title: "Two Sum", category: "Arrays & Hashing", difficulty: "easy" },
  {
    id: "2",
    slug: "connected-components",
    title: "Number of Connected Components in an Undirected Graph",
    category: "Graphs",
    difficulty: "medium",
  },
];

function stubPhone(isPhone: boolean): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: isPhone,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
}

beforeEach(() => {
  mockProblems.problems = PROBLEMS;
  mockRoomState.state = { ...mockRoomState.state, problemId: null };
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("phone rows (AC-L8a)", () => {
  it("shows no category in a row at phone width but keeps the difficulty", () => {
    stubPhone(true);
    render(<ProblemsPage />);

    for (const problem of PROBLEMS) {
      const row = screen.getByTestId(`problem-option-${problem.slug}`);
      expect(within(row).queryByText(problem.category)).toBeNull();
      expect(within(row).getByText(problem.difficulty)).toBeInTheDocument();
    }
  });

  it("lets a title wrap to 2 lines at phone width instead of truncating to 1", () => {
    stubPhone(true);
    render(<ProblemsPage />);

    const row = screen.getByTestId("problem-option-connected-components");
    const title = within(row).getByText(PROBLEMS[1].title, { exact: true });
    expect(title).toHaveClass("line-clamp-2");
    expect(title).not.toHaveClass("truncate");
    expect(row).not.toHaveClass("h-12");
  });

  it("keeps the Current tag outside the title element at phone width", () => {
    stubPhone(true);
    mockRoomState.state = { ...mockRoomState.state, problemId: "2" };
    render(<ProblemsPage />);

    const row = screen.getByTestId("problem-option-connected-components");
    const title = within(row).getByText(PROBLEMS[1].title, { exact: true });
    expect(within(row).getByText("Current")).toBeInTheDocument();
    expect(title).not.toContainElement(within(row).getByText("Current"));
  });

  it("shows the category in each row at desktop width", () => {
    stubPhone(false);
    render(<ProblemsPage />);

    for (const problem of PROBLEMS) {
      const row = screen.getByTestId(`problem-option-${problem.slug}`);
      expect(within(row).getByText(problem.category)).toBeInTheDocument();
    }
  });
});

describe("sticky phone Filters (AC-L14)", () => {
  it("removes the panel from the sticky bar when Filters is pressed again", async () => {
    stubPhone(true);
    const user = userEvent.setup();
    render(<ProblemsPage />);
    const filters = screen.getByRole("button", { name: /^Filters\b/ });

    await user.click(filters);
    expect(filters).toHaveAttribute("aria-expanded", "true");
    await user.click(filters);

    expect(filters).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("combobox", { name: "Category" })).toBeNull();
    expect(document.getElementById("problems-phone-filters")).toBeNull();
  });

  it("keeps the panel's spacing inside the panel so the bar grows by the panel height", async () => {
    stubPhone(true);
    const user = userEvent.setup();
    render(<ProblemsPage />);

    await user.click(screen.getByRole("button", { name: /^Filters\b/ }));

    const bar = screen.getByTestId("problems-filter-bar");
    const panel = document.getElementById("problems-phone-filters");
    expect(bar.className).not.toMatch(/(^|\s)gap-y-/);
    expect(panel?.className).toMatch(/(^|\s)pt-4(\s|$)/);
  });

  it("keeps the Import button out of the sticky bar", () => {
    stubPhone(true);
    render(<ProblemsPage />);

    const bar = screen.getByTestId("problems-filter-bar");
    expect(bar).not.toContainElement(screen.getByTestId("open-import-dialog"));
  });
});
