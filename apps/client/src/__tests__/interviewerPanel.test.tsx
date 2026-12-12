import type { InterviewerMessage } from "@codeshare/shared";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { InterviewerPanel } from "../components/InterviewerPanel.tsx";
import * as editorHighlight from "../lib/editorHighlight.ts";

function message(overrides?: Partial<InterviewerMessage>): InterviewerMessage {
  return {
    id: "m1",
    role: "interviewer",
    text: "What is the complexity of that loop?",
    timestamp: new Date().toISOString(),
    authorName: "AI interviewer",
    problemId: "p1",
    ...overrides,
  };
}

function renderPanel(overrides?: Partial<Parameters<typeof InterviewerPanel>[0]>) {
  const props = {
    enabled: true,
    phase: "coding" as const,
    transcript: [message()],
    error: null,
    scorecardPending: false,
    connected: true,
    canToggle: true,
    onToggle: vi.fn(),
    onSendMessage: vi.fn(),
    onEndInterview: vi.fn(),
    onSeen: vi.fn(),
    ...overrides,
  };
  render(<InterviewerPanel {...props} />);
  return props;
}

describe("InterviewerPanel", () => {
  it("shows an enable CTA when the interviewer is off", () => {
    const props = renderPanel({ enabled: false });

    const button = screen.getByTestId("interviewer-enable-button");
    fireEvent.click(button);
    expect(props.onToggle).toHaveBeenCalledWith(true);
  });

  it("hides the enable CTA for candidates in interview mode", () => {
    renderPanel({ enabled: false, canToggle: false });

    expect(screen.queryByTestId("interviewer-enable-button")).toBeNull();
    expect(screen.getByText(/Only the interviewer/)).toBeDefined();
  });

  it("renders the transcript with roles", () => {
    renderPanel({
      transcript: [message(), message({ id: "m2", role: "user", text: "I'll use a hash map." })],
    });

    expect(screen.getByText("What is the complexity of that loop?")).toBeDefined();
    expect(screen.getByText("I'll use a hash map.")).toBeDefined();
  });

  it("sends a reply and clears the input", () => {
    const props = renderPanel();

    const input = screen.getByTestId("interviewer-input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "O(n) with a hash map" } });
    fireEvent.click(screen.getByTestId("interviewer-send-button"));

    expect(props.onSendMessage).toHaveBeenCalledWith("O(n) with a hash map");
    expect(input.value).toBe("");
  });

  it("sends on Enter", () => {
    const props = renderPanel();

    const input = screen.getByTestId("interviewer-input");
    fireEvent.change(input, { target: { value: "sorted two pointers" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(props.onSendMessage).toHaveBeenCalledWith("sorted two pointers");
  });

  it("requests an editor line highlight when a line chip is clicked", () => {
    const spy = vi.spyOn(editorHighlight, "requestLineHighlight");
    renderPanel({ transcript: [message({ lineRef: 14 })] });

    fireEvent.click(screen.getByTestId("interviewer-line-ref"));

    expect(spy).toHaveBeenCalledWith(14);
    spy.mockRestore();
  });

  it("offers End interview while active and hides input when wrapped", () => {
    const props = renderPanel();
    fireEvent.click(screen.getByTestId("interviewer-end-button"));
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "End interview" }),
    );
    expect(props.onEndInterview).toHaveBeenCalled();
  });

  it("keeps the interview running when the End interview confirm is cancelled", () => {
    const props = renderPanel();
    fireEvent.click(screen.getByTestId("interviewer-end-button"));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(props.onEndInterview).not.toHaveBeenCalled();
  });

  it("hides End interview from candidates in interview mode but keeps the chat input", () => {
    renderPanel({ canToggle: false });

    expect(screen.queryByTestId("interviewer-end-button")).toBeNull();
    expect(screen.getByTestId("interviewer-input")).toBeDefined();
  });

  it("hides the input after the interview wraps", () => {
    renderPanel({ phase: "wrapped" });

    expect(screen.queryByTestId("interviewer-input")).toBeNull();
    expect(screen.getByText("Interview complete")).toBeDefined();
  });

  it("shows the scorecard pending indicator", () => {
    renderPanel({ scorecardPending: true });
    expect(screen.getByText(/Compiling your scorecard/)).toBeDefined();
  });

  it("marks messages as seen", () => {
    const props = renderPanel();
    expect(props.onSeen).toHaveBeenCalled();
  });
});
