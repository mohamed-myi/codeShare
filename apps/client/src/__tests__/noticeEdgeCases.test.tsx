import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Notice, NoticeProvider, type Notify, useNotify } from "../providers/NoticeProvider.tsx";

const captured: { notify: Notify | null } = { notify: null };

function Capture() {
  captured.notify = useNotify();
  return null;
}

afterEach(() => {
  vi.useRealTimers();
  captured.notify = null;
});

describe("notice edge cases", () => {
  it("does nothing when notify is called outside a NoticeProvider", () => {
    render(<Capture />);
    expect(() => captured.notify?.({ kind: "info", text: "Nobody hears this" })).not.toThrow();
    expect(screen.queryByText("Nobody hears this")).toBeNull();
  });

  it("renders a state-bound Notice in place outside a NoticeProvider", () => {
    render(<Notice kind="info" text="Inline notice" />);
    expect(screen.getByText("Inline notice")).toBeInTheDocument();
  });

  it("puts a state-bound error Notice in the alert region", () => {
    render(
      <NoticeProvider>
        <Notice kind="error" text="Bound error" />
      </NoticeProvider>,
    );
    expect(screen.getByText("Bound error").closest('[role="alert"]')).not.toBeNull();
  });

  it("removes an error notice by itself too", () => {
    vi.useFakeTimers();
    render(
      <NoticeProvider>
        <Capture />
      </NoticeProvider>,
    );
    act(() => captured.notify?.({ kind: "error", text: "Brief error" }));
    expect(screen.getByText("Brief error")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.queryByText("Brief error")).toBeNull();
  });

  it("clears pending timers on unmount without errors", () => {
    vi.useFakeTimers();
    const { unmount } = render(
      <NoticeProvider>
        <Capture />
      </NoticeProvider>,
    );
    act(() => captured.notify?.({ kind: "info", text: "Pending" }));
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps the same notify across renders so socket bindings aren't rebound", () => {
    const { rerender } = render(
      <NoticeProvider>
        <Capture />
      </NoticeProvider>,
    );
    const first = captured.notify;
    rerender(
      <NoticeProvider>
        <Capture />
      </NoticeProvider>,
    );
    expect(captured.notify).toBe(first);
  });
});
