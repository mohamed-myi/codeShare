import type { ProblemListItem } from "@codeshare/shared";
import { render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Select } from "../components/Select.tsx";
import { useMediaQuery } from "../hooks/useMediaQuery.ts";

const mockProblems = vi.hoisted(() => ({
  problems: [] as ProblemListItem[],
  loading: false,
  error: null as string | null,
}));

const mockRoomState = vi.hoisted(() => ({
  state: {
    mode: "collaboration",
    users: [] as Array<{ id: string; displayName: string; role: string; connected: boolean }>,
    currentUserId: null as string | null,
    problemId: null as string | null,
    executionInProgress: false,
    isHintStreaming: false,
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

beforeEach(() => {
  mockProblems.problems = PROBLEMS;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useMediaQuery", () => {
  it("returns false when matchMedia is unavailable", () => {
    vi.stubGlobal("matchMedia", undefined);
    const { result } = renderHook(() => useMediaQuery("(max-width: 639px)"));
    expect(result.current).toBe(false);
  });

  it("returns the query result when matchMedia exists", () => {
    stubPhone(true);
    const { result } = renderHook(() => useMediaQuery("(max-width: 639px)"));
    expect(result.current).toBe(true);
  });
});

describe("Select menu width", () => {
  const options = [{ value: "a", label: "Alpha" }];

  it("keeps the menu at the trigger width by default", async () => {
    const user = userEvent.setup();
    render(<Select value="" onChange={vi.fn()} options={options} ariaLabel="Pick" />);
    await user.click(screen.getByRole("combobox", { name: "Pick" }));
    expect(screen.getByRole("listbox")).toHaveClass("w-full");
  });

  it("sizes the menu to its content when asked, but never narrower than the trigger", async () => {
    const user = userEvent.setup();
    render(
      <Select value="" onChange={vi.fn()} options={options} ariaLabel="Pick" menuWidth="content" />,
    );
    await user.click(screen.getByRole("combobox", { name: "Pick" }));
    const listbox = screen.getByRole("listbox");
    expect(listbox).toHaveClass("w-max", "min-w-full");
    expect(listbox).not.toHaveClass("w-full");
  });
});

describe("ProblemsPage filter edge cases", () => {
  it("shows the filter-only empty state with Clear filters when no search is typed", async () => {
    stubPhone(false);
    const user = userEvent.setup();
    render(<ProblemsPage />);
    await user.click(screen.getByRole("combobox", { name: "Category" }));
    await user.click(screen.getByRole("option", { name: "Trees" }));
    await user.click(screen.getByRole("combobox", { name: "Difficulty" }));
    await user.click(screen.getByRole("option", { name: "Hard" }));

    expect(screen.getByText("No problems match your filters.")).toBeInTheDocument();
    expect(screen.getByTestId("problem-count")).toHaveTextContent("0 of 2");
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByTestId("problem-count")).toHaveTextContent("2 problems");
  });

  it("treats a whitespace-only search as no search", async () => {
    stubPhone(false);
    const user = userEvent.setup();
    render(<ProblemsPage />);
    await user.type(screen.getByRole("textbox", { name: /search problems/i }), "   ");
    await new Promise((r) => setTimeout(r, 350));
    expect(screen.getAllByTestId(/^problem-option-/)).toHaveLength(2);
    expect(screen.getByTestId("problem-count")).toHaveTextContent("2 problems");
  });

  it("shows the active filter count on the phone Filters button", async () => {
    stubPhone(true);
    const user = userEvent.setup();
    render(<ProblemsPage />);
    const button = screen.getByRole("button", { name: /^Filters\b/ });
    expect(button).toHaveAttribute("aria-expanded", "false");
    await user.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    await user.click(screen.getByRole("combobox", { name: "Category" }));
    await user.click(screen.getByRole("option", { name: "Trees" }));
    await waitFor(() => expect(button).toHaveTextContent("Filters (1)"));
  });

  it("announces the count and the no-results message through live regions that stay mounted", async () => {
    stubPhone(false);
    const user = userEvent.setup();
    render(<ProblemsPage />);
    const count = screen.getByTestId("problem-count");
    expect(count).toHaveAttribute("role", "status");
    const regionsBefore = screen.getAllByRole("status");

    await user.type(screen.getByRole("textbox", { name: /search problems/i }), "zzzq");
    const message = await screen.findByText(/No matches for/);
    const region = message.closest('[role="status"]');
    expect(region).not.toBeNull();
    expect(regionsBefore).toContain(region);
    expect(screen.getByTestId("problem-count")).toBe(count);
    expect(count).toHaveTextContent("0 of 2");
    expect(region?.contains(screen.getByRole("button", { name: "Clear filters" }))).toBe(false);
  });
});
