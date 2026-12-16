// Edge cases for the interview timer beyond the t13-timer acceptance tests.
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { InterviewTimer } from "../components/InterviewTimer.tsx";
import { formatElapsed } from "../hooks/useInterviewTimer.ts";

describe("formatElapsed", () => {
  it.each([
    [0, "0:00"],
    [999, "0:00"],
    [61_000, "1:01"],
    [3_600_000, "60:00"],
    [10_859_000, "180:59"],
    [-5_000, "0:00"],
  ])("formats %i ms as %s", (ms, text) => {
    expect(formatElapsed(ms)).toBe(text);
  });
});

function renderTimer(onSetTarget = vi.fn()) {
  render(
    <InterviewTimer
      interviewStartedAt="2026-12-12T10:00:00.000Z"
      interviewEndedAt={null}
      interviewElapsedMs={60_000}
      interviewTargetMinutes={null}
      canSetTarget
      onSetTarget={onSetTarget}
    />,
  );
  return onSetTarget;
}

describe("InterviewTimer target control", () => {
  it("rejects a fractional target with a message and sends nothing", async () => {
    const user = userEvent.setup();
    const onSetTarget = renderTimer();

    await user.click(screen.getByRole("button", { name: /target/i }));
    await user.type(screen.getByRole("spinbutton", { name: /target minutes/i }), "30.5{Enter}");

    expect(onSetTarget).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a whole number from 5 to 180.");
  });

  it("rejects an empty target", async () => {
    const user = userEvent.setup();
    const onSetTarget = renderTimer();

    await user.click(screen.getByRole("button", { name: /target/i }));
    await user.click(screen.getByRole("button", { name: "Set" }));

    expect(onSetTarget).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("closes on Escape without sending, and returns focus to the control", async () => {
    const user = userEvent.setup();
    const onSetTarget = renderTimer();
    const control = screen.getByRole("button", { name: /target/i });

    await user.click(control);
    await user.type(screen.getByRole("spinbutton", { name: /target minutes/i }), "30");
    await user.keyboard("{Escape}");

    expect(onSetTarget).not.toHaveBeenCalled();
    expect(screen.queryByRole("spinbutton")).toBeNull();
    expect(control).toHaveFocus();
  });

  it("closes after a valid target is sent", async () => {
    const user = userEvent.setup();
    const onSetTarget = renderTimer();

    await user.click(screen.getByRole("button", { name: /target/i }));
    await user.type(screen.getByRole("spinbutton", { name: /target minutes/i }), "45{Enter}");

    expect(onSetTarget).toHaveBeenCalledWith(45);
    expect(screen.queryByRole("spinbutton")).toBeNull();
  });
});
