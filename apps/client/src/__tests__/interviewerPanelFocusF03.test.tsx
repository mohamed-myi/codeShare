import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { InterviewerPanel } from "../components/InterviewerPanel.tsx";

// Edge cases for f03-ai-panel-controls at the panel boundary: focus only moves when a state
// change removed the focused control (R-24), and the off state after the end.

type Props = Parameters<typeof InterviewerPanel>[0];

function baseProps(overrides: Partial<Props> = {}): Props {
  return {
    enabled: false,
    phase: "coding",
    transcript: [],
    error: null,
    scorecardPending: false,
    connected: true,
    canToggle: true,
    viewerRole: "interviewer",
    onRequestStart: vi.fn(),
    onRequestTurnOff: vi.fn(),
    onSendMessage: vi.fn(),
    onRequestEnd: vi.fn(),
    onSeen: vi.fn(),
    ...overrides,
  };
}

function renderWithOutside(props: Props) {
  const view = render(
    <>
      <button type="button">Outside</button>
      <InterviewerPanel {...props} />
    </>,
  );
  const rerender = (next: Props) =>
    view.rerender(
      <>
        <button type="button">Outside</button>
        <InterviewerPanel {...next} />
      </>,
    );
  return { rerender };
}

describe("InterviewerPanel focus after a state change", () => {
  it("leaves focus alone when it moved elsewhere before the AI came on", async () => {
    const user = userEvent.setup();
    const props = baseProps();
    const { rerender } = renderWithOutside(props);

    await user.click(screen.getByRole("button", { name: "Start AI interview" }));
    await user.click(screen.getByRole("button", { name: "Outside" }));
    rerender({ ...props, enabled: true });

    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Outside" }));
  });

  it("moves focus to the phase label when the focused End unmounts as the session wraps", async () => {
    const user = userEvent.setup();
    const props = baseProps({ enabled: true });
    const { rerender } = renderWithOutside(props);

    await user.click(screen.getByRole("button", { name: /^end interview$/i }));
    rerender({ ...props, phase: "wrapped" });

    expect(document.activeElement?.textContent).toBe("Interview complete");
  });

  it("moves focus to the ended text when the interview ends while Start has focus", async () => {
    const user = userEvent.setup();
    const props = baseProps();
    const { rerender } = renderWithOutside(props);

    await user.click(screen.getByRole("button", { name: "Start AI interview" }));
    rerender({ ...props, isInterviewEnded: true });

    expect(document.activeElement?.textContent).toBe("The interview has ended.");
  });

  it("doesn't move focus on a change that keeps the focused control", async () => {
    const user = userEvent.setup();
    const props = baseProps({ enabled: true });
    const { rerender } = renderWithOutside(props);

    const turnOff = screen.getByRole("button", { name: "Turn off AI interviewer" });
    await user.click(turnOff);
    rerender({ ...props, phase: "wrapped" });

    expect(document.activeElement).toBe(turnOff);
  });
});

describe("InterviewerPanel off state after the end", () => {
  it("shows the candidate only the ended text, with an error as an alert", () => {
    render(
      <InterviewerPanel
        {...baseProps({
          viewerRole: "candidate",
          canToggle: false,
          isInterviewEnded: true,
          error: "Try again.",
        })}
      />,
    );

    expect(screen.getByText("The interview has ended.")).toBeInTheDocument();
    expect(screen.queryByText(/only the interviewer/i)).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Try again.");
  });

  it("offers no Turn off to someone who can't control the AI", () => {
    render(<InterviewerPanel {...baseProps({ enabled: true, canToggle: false })} />);

    expect(screen.queryByRole("button", { name: /turn off/i })).not.toBeInTheDocument();
  });
});
