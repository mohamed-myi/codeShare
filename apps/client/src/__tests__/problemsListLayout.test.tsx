import type { ProblemListItem } from "@codeshare/shared";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Problems page (longrun live-test-fixes, task b05-problems-list): AC-L8b (each title has a
// tooltip with the full title at every width) and the structure behind AC-L14 (the open
// phone Filters panel sits in the sticky bar). The layout itself is checked in
// e2e/tests/83-problems-list-layout.spec.ts (R-17).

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

const LONG_TITLE = "Construct Binary Tree from Preorder and Inorder Traversal";

const PROBLEMS: ProblemListItem[] = [
  { id: "1", slug: "two-sum", title: "Two Sum", category: "Arrays & Hashing", difficulty: "easy" },
  {
    id: "2",
    slug: "construct-binary-tree",
    title: LONG_TITLE,
    category: "Trees",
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

describe("AC-L8b: problem title tooltips", () => {
  for (const isPhone of [true, false]) {
    const width = isPhone ? "phone width" : "desktop width";

    it(`gives every title a title attribute with the full title at ${width}`, () => {
      stubPhone(isPhone);
      render(<ProblemsPage />);

      for (const problem of PROBLEMS) {
        const row = screen.getByTestId(`problem-option-${problem.slug}`);
        const title = within(row).getByText(problem.title, { exact: true });
        expect(title).toHaveAttribute("title", problem.title);
      }
    });
  }

  it("keeps the full title in the tooltip on the current problem's row", () => {
    stubPhone(true);
    mockRoomState.state = { ...mockRoomState.state, problemId: "2" };
    render(<ProblemsPage />);

    const row = screen.getByTestId("problem-option-construct-binary-tree");
    expect(within(row).getByText(LONG_TITLE, { exact: true })).toHaveAttribute("title", LONG_TITLE);
  });
});

describe("AC-L14: the open phone Filters panel", () => {
  it("renders inside the sticky filter bar, under the search box", async () => {
    stubPhone(true);
    const user = userEvent.setup();
    render(<ProblemsPage />);

    await user.click(screen.getByRole("button", { name: /^Filters\b/ }));

    const bar = screen.getByTestId("problems-filter-bar");
    const category = screen.getByRole("combobox", { name: "Category" });
    expect(bar).toContainElement(category);
    expect(bar).toContainElement(screen.getByRole("combobox", { name: "Difficulty" }));
    expect(category).toHaveFocus();
  });
});
