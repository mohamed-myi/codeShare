import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

// The module doesn't exist until the feature is built, so it's loaded by path with its expected shape.
type NotifyInput = {
  kind: "error" | "info";
  text: string;
  action?: { label: string; onClick: () => void };
  isSticky?: boolean;
};
type NoticeModule = {
  NoticeProvider: (props: { children: ReactNode }) => ReactNode;
  useNotify: () => (input: NotifyInput) => unknown;
};
const NOTICE_MODULE_PATH = "../providers/NoticeProvider.tsx";
const { NoticeProvider, useNotify } = (await import(
  /* @vite-ignore */ NOTICE_MODULE_PATH
)) as NoticeModule;

// AC-F56, R-8, R-11: the overlay notice system.

type Notify = ReturnType<typeof useNotify>;

const captured: { notify: Notify | null } = { notify: null };

function Capture() {
  captured.notify = useNotify();
  return <div data-testid="page">Page content</div>;
}

function renderProvider() {
  const view = render(
    <NoticeProvider>
      <Capture />
    </NoticeProvider>,
  );
  const notify = captured.notify;
  if (!notify) throw new Error("useNotify returned nothing");
  return { ...view, notify };
}

function show(notify: Notify, input: Parameters<Notify>[0]) {
  act(() => {
    notify(input);
  });
}

function politeRegionOf(element: HTMLElement) {
  return element.closest('[aria-live="polite"], [role="status"]');
}

function alertRegionOf(element: HTMLElement) {
  return element.closest('[role="alert"], [aria-live="assertive"]');
}

/** Tests run without CSS, so the overlay is checked by its positioning class. */
function isInOverlay(element: HTMLElement) {
  let node: HTMLElement | null = element;
  while (node) {
    if (node.classList.contains("fixed") || node.classList.contains("absolute")) return true;
    node = node.parentElement;
  }
  return false;
}

afterEach(() => {
  vi.useRealTimers();
  captured.notify = null;
});

describe("NoticeProvider", () => {
  it("renders both live regions before any notice is shown", () => {
    renderProvider();

    expect(document.querySelector('[aria-live="polite"], [role="status"]')).not.toBeNull();
    expect(document.querySelector('[role="alert"]')).not.toBeNull();
    expect(screen.getByTestId("page")).toHaveTextContent("Page content");
  });

  it("announces an error notice with role alert, outside the page, in an overlay", () => {
    const { notify } = renderProvider();

    show(notify, { kind: "error", text: "Room not found." });

    const text = screen.getByText("Room not found.");
    expect(alertRegionOf(text)).not.toBeNull();
    expect(politeRegionOf(text)).toBeNull();
    expect(screen.getByTestId("page")).not.toContainElement(text);
    expect(isInOverlay(text)).toBe(true);
  });

  it("announces any other notice through the polite live region, not as an alert", () => {
    const { notify } = renderProvider();

    show(notify, { kind: "info", text: "Alex picked Two Sum" });

    const text = screen.getByText("Alex picked Two Sum");
    expect(politeRegionOf(text)).not.toBeNull();
    expect(alertRegionOf(text)).toBeNull();
    expect(screen.getByTestId("page")).not.toContainElement(text);
    expect(isInOverlay(text)).toBe(true);
  });

  it("shows several notices at once", () => {
    const { notify } = renderProvider();

    show(notify, { kind: "info", text: "First notice" });
    show(notify, { kind: "error", text: "Second notice" });

    expect(screen.getByText("First notice")).toBeInTheDocument();
    expect(screen.getByText("Second notice")).toBeInTheDocument();
  });

  it("renders 1 action button that runs its handler", () => {
    const { notify } = renderProvider();
    const onClick = vi.fn();

    show(notify, { kind: "info", text: "Something happened", action: { label: "Undo", onClick } });

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("removes a notice that isn't sticky by itself", () => {
    vi.useFakeTimers();
    const { notify } = renderProvider();

    show(notify, { kind: "info", text: "Short-lived notice" });
    expect(screen.getByText("Short-lived notice")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(60_000);
    });

    expect(screen.queryByText("Short-lived notice")).not.toBeInTheDocument();
  });

  it("keeps a sticky notice until it's dismissed with a named control", () => {
    vi.useFakeTimers();
    const { notify } = renderProvider();

    show(notify, { kind: "info", text: "Sticky notice", isSticky: true });
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.getByText("Sticky notice")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /dismiss/i }));

    expect(screen.queryByText("Sticky notice")).not.toBeInTheDocument();
  });

  it("renders notice text as text, never as HTML", () => {
    const { notify } = renderProvider();
    const hostile = '<img src="x" data-testid="injected">Alex picked Two Sum';

    show(notify, { kind: "info", text: hostile });

    expect(screen.getByText(hostile)).toBeInTheDocument();
    expect(screen.queryByTestId("injected")).toBeNull();
    expect(document.querySelector("img")).toBeNull();
  });
});
