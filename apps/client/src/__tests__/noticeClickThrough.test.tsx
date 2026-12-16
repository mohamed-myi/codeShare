import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { NoticeCard } from "../components/NoticeStack.tsx";

// The overlay floats over the Solver toolbar. A notice with nothing to press must let
// clicks reach the page under it, or a pick notice blocks Run for its whole lifetime.
describe("notice click-through", () => {
  it("lets pointer events pass through a notice with no buttons", () => {
    render(<NoticeCard kind="info" text="Alex picked Two Sum" testId="card" />);
    const card = screen.getByTestId("card");
    expect(card).toHaveClass("pointer-events-none");
    expect(card).not.toHaveClass("pointer-events-auto");
  });

  it("lets pointer events pass through an error notice with no buttons", () => {
    render(<NoticeCard kind="error" text="Something failed" testId="card" />);
    expect(screen.getByTestId("card")).toHaveClass("pointer-events-none");
  });

  it("keeps a dismissible notice's button clickable, and the card click-through", () => {
    const onDismiss = vi.fn();
    render(<NoticeCard kind="info" text="Sticky" onDismiss={onDismiss} testId="card" />);
    expect(screen.getByTestId("card")).toHaveClass("pointer-events-none");
    expect(screen.getByRole("button", { name: "Dismiss notice" })).toHaveClass(
      "pointer-events-auto",
    );
    fireEvent.click(screen.getByRole("button", { name: "Dismiss notice" }));
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it("keeps a notice's action clickable, and the card click-through", () => {
    const onClick = vi.fn();
    render(
      <NoticeCard
        kind="info"
        text="The editor was reset."
        action={{ label: "Undo", onClick }}
        testId="card"
      />,
    );
    expect(screen.getByTestId("card")).toHaveClass("pointer-events-none");
    expect(screen.getByRole("button", { name: "Undo" })).toHaveClass("pointer-events-auto");
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(onClick).toHaveBeenCalledOnce();
  });
});

it.each([
  true,
  false,
])("dismiss returns to the previous control when connected (%s), otherwise main", (connected) => {
  function page(showPrevious: boolean, showNotice: boolean) {
    return (
      <main>
        {showPrevious && <button type="button">Run</button>}
        {showNotice && (
          <NoticeCard
            kind="info"
            text="Sticky"
            onDismiss={() => view.rerender(page(connected, false))}
          />
        )}
      </main>
    );
  }

  const view = render(page(true, true));
  const previous = screen.getByRole("button", { name: "Run" });
  const dismiss = screen.getByRole("button", { name: "Dismiss notice" });
  previous.focus();
  dismiss.focus();
  if (!connected) view.rerender(page(false, true));
  fireEvent.click(dismiss);
  expect(dismiss).not.toBeInTheDocument();
  expect(connected ? previous : screen.getByRole("main")).toHaveFocus();
});
