import { type PendingHintRequest, type ProblemListItem, SocketEvents } from "@codeshare/shared";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockNavigate = vi.hoisted(() => vi.fn());

const mockRoomState = vi.hoisted(() => ({
  state: {
    isImportEnabled: true,
    roomCode: "abc-xyz",
    mode: "collaboration" as "collaboration" | "interview",
    maxUsers: 2,
    users: [] as Array<{ id: string; displayName: string; role: string; connected: boolean }>,
    problemId: null as string | null,
    language: "python",
    hintsUsed: 0,
    hintLimit: 2,
    pendingHintRequest: null as PendingHintRequest | null,
    customTestCases: [],
    submissionsUsed: 0,
    submissionLimit: 20,
    executionInProgress: false,
    createdAt: "",
    lastActivityAt: "",
    currentUserId: null as string | null,
    currentProblem: null,
    visibleTestCases: [],
    parameterNames: [],
    lastError: null as string | null,
    executionResult: null,
    importStatus: null as { status: string; message?: string } | null,
    hintTexts: [],
    streamingHintText: "",
    solution: null as string | null,
    isHintStreaming: false,
  },
  dispatch: vi.fn(),
}));

const mockProblems = vi.hoisted(() => ({
  problems: [] as ProblemListItem[],
  loading: false,
  error: null as string | null,
}));

const mockSocket = vi.hoisted(() => ({
  emit: vi.fn(),
}));

vi.mock("../hooks/useRoom.ts", () => ({
  useRoom: () => mockRoomState,
}));

vi.mock("../hooks/useSocket.ts", () => ({
  useSocket: () => ({ socket: mockSocket, connected: true }),
}));

vi.mock("../hooks/useProblems.ts", () => ({
  useProblems: () => mockProblems,
}));

vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual<typeof import("react-router-dom")>("react-router-dom");
  return {
    ...actual,
    useNavigate: () => mockNavigate,
    useParams: () => ({ roomCode: "abc-xyz" }),
  };
});

import { ProblemsPage } from "../pages/ProblemsPage.tsx";

describe("ProblemsPage", () => {
  beforeEach(() => {
    mockProblems.problems = [];
    mockRoomState.state.importStatus = null;
    mockRoomState.state.currentUserId = null;
    mockRoomState.dispatch.mockClear();
    mockSocket.emit.mockClear();
    mockNavigate.mockClear();
  });

  it("renders a scrolling title block with a persistent controls row", () => {
    render(<ProblemsPage />);

    expect(screen.getByRole("heading", { level: 1, name: "Problems" })).toBeInTheDocument();
    expect(screen.getByTestId("problems-filter-bar")).toBeInTheDocument();
    expect(screen.getByTestId("open-import-dialog")).toBeInTheDocument();
  });

  it("closes import dialog when importStatus becomes saved", () => {
    const { rerender } = render(<ProblemsPage />);

    mockRoomState.state.importStatus = { status: "saved" };
    rerender(<ProblemsPage />);

    expect(mockNavigate).not.toHaveBeenCalled();
    expect(screen.queryByTestId("import-dialog")).toBeNull();
  });

  it("keeps problem selection disabled until the local user has joined the room", async () => {
    const user = userEvent.setup();
    mockProblems.problems = [
      {
        id: "problem-1",
        slug: "climbing-stairs",
        title: "Climbing Stairs",
        difficulty: "easy",
        category: "1-D Dynamic Programming",
      },
    ];

    render(<ProblemsPage />);

    const option = screen.getByTestId("problem-option-climbing-stairs");
    expect(option).toBeDisabled();
    expect(screen.getByTestId("joining-room-message")).toBeInTheDocument();

    await user.click(option);

    expect(mockSocket.emit).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it("selects a problem after the local user has joined the room", async () => {
    const user = userEvent.setup();
    mockRoomState.state.currentUserId = "user-1";
    mockRoomState.state.users = [
      {
        id: "user-1",
        displayName: "Solo Dev",
        role: "peer",
        connected: true,
      },
    ];
    mockProblems.problems = [
      {
        id: "problem-1",
        slug: "climbing-stairs",
        title: "Climbing Stairs",
        difficulty: "easy",
        category: "1-D Dynamic Programming",
      },
    ];

    render(<ProblemsPage />);

    await user.click(screen.getByTestId("problem-option-climbing-stairs"));

    expect(mockSocket.emit).toHaveBeenCalledWith(SocketEvents.PROBLEM_SELECT, {
      problemId: "problem-1",
    });
    expect(mockNavigate).toHaveBeenCalledWith("/room/abc-xyz/session/solve");
  });
  it("gives the title column a larger flexible share than the category column at any width", () => {
    mockProblems.problems = [
      {
        id: "problem-1",
        slug: "climbing-stairs",
        title: "Climbing Stairs",
        difficulty: "easy",
        category: "1-D Dynamic Programming",
      },
    ];

    render(<ProblemsPage />);

    const row = screen.getByTestId("problem-option-climbing-stairs");
    const template = [...row.classList].find((cls) => cls.startsWith("grid-cols-["));
    expect(template).toBeDefined();
    const tracks = (template ?? "").slice("grid-cols-[".length, -1).split("_");
    expect(tracks).toHaveLength(4);
    const [, titleTrack, categoryTrack] = tracks;
    // A fixed max on the category track would claim the free width before the title's fr track.
    const frOf = (track: string | undefined): number | null => {
      const match = /^minmax\(0,(\d+(?:\.\d+)?)fr\)$/.exec(track ?? "");
      return match ? Number(match[1]) : null;
    };
    const titleFr = frOf(titleTrack);
    const categoryFr = frOf(categoryTrack);
    expect(titleFr, `title track: ${titleTrack}`).not.toBeNull();
    expect(categoryFr, `category track: ${categoryTrack}`).not.toBeNull();
    expect(titleFr ?? 0).toBeGreaterThan(categoryFr ?? 0);
  });
});
