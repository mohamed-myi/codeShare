import type { ProblemListItem } from "@codeshare/shared";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Cleanup group c1 at the Problems page: entry 11 (the Import dialog doesn't reopen by
// itself), entry 12 (Clear filters returns focus to the search) and entry 13 (opening the
// phone Filters panel moves focus into it).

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
  { id: "2", slug: "invert", title: "Invert Binary Tree", category: "Trees", difficulty: "easy" },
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

function setImportEnabled(enabled: boolean): void {
  mockRoomState.state = { ...mockRoomState.state, isImportEnabled: enabled };
}

beforeEach(() => {
  mockProblems.problems = PROBLEMS;
  setImportEnabled(true);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("entry 11: the Import dialog doesn't reopen by itself (Problems)", () => {
  it("stays closed after the flag goes off and comes back", async () => {
    stubPhone(false);
    const user = userEvent.setup();
    const { rerender } = render(<ProblemsPage />);

    await user.click(screen.getByTestId("open-import-dialog"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    setImportEnabled(false);
    rerender(<ProblemsPage />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    setImportEnabled(true);
    rerender(<ProblemsPage />);
    expect(screen.getByTestId("open-import-dialog")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("entry 12: Clear filters keeps keyboard focus", () => {
  it("moves focus to the search input", async () => {
    stubPhone(false);
    const user = userEvent.setup();
    render(<ProblemsPage />);

    await user.type(screen.getByRole("textbox", { name: /search problems/i }), "zzzq");
    await user.click(await screen.findByRole("button", { name: "Clear filters" }));

    expect(screen.getByRole("textbox", { name: /search problems/i })).toHaveFocus();
  });
});

describe("entry 13: the phone Filters panel", () => {
  it("moves focus to the Category trigger when it opens", async () => {
    stubPhone(true);
    const user = userEvent.setup();
    render(<ProblemsPage />);

    await user.click(screen.getByRole("button", { name: /^Filters\b/ }));

    expect(screen.getByRole("combobox", { name: "Category" })).toHaveFocus();
  });

  it("leaves focus on the Filters button when it closes", async () => {
    stubPhone(true);
    const user = userEvent.setup();
    render(<ProblemsPage />);
    const button = screen.getByRole("button", { name: /^Filters\b/ });

    await user.click(button);
    await user.click(button);

    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(button).toHaveFocus();
  });
});
