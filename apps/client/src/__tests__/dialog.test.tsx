import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Dialog, DialogTitle } from "../components/Dialog.tsx";

function Harness({ withFocusable = true, useInitialFocus = false, closeOnBackdropClick = false }) {
  const [isOpen, setIsOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <div>
      <button type="button" onClick={() => setIsOpen(true)}>
        Open
      </button>
      <Dialog
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
        initialFocusRef={useInitialFocus ? inputRef : undefined}
        closeOnBackdropClick={closeOnBackdropClick}
        backdropTestId="backdrop"
      >
        <DialogTitle>Title</DialogTitle>
        {withFocusable ? (
          <>
            <button type="button">First</button>
            <input ref={inputRef} aria-label="Field" />
          </>
        ) : null}
      </Dialog>
    </div>
  );
}

describe("Dialog", () => {
  it("focuses the initialFocusRef element when given", async () => {
    const user = userEvent.setup();
    render(<Harness useInitialFocus />);
    await user.click(screen.getByRole("button", { name: "Open" }));
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Field" }));
  });

  it("focuses the panel and keeps focus there when nothing inside is focusable", async () => {
    const user = userEvent.setup();
    render(<Harness withFocusable={false} />);
    await user.click(screen.getByRole("button", { name: "Open" }));
    const dialog = screen.getByRole("dialog", { name: "Title" });
    expect(document.activeElement).toBe(dialog);
    await user.tab();
    expect(document.activeElement).toBe(dialog);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(dialog);
  });

  it("closes on a backdrop click only when enabled, and returns focus to the opener", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Open" }));
    await user.click(screen.getByTestId("backdrop"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    unmount();

    render(<Harness closeOnBackdropClick />);
    const opener = screen.getByRole("button", { name: "Open" });
    await user.click(opener);
    await user.click(screen.getByRole("dialog"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.click(screen.getByTestId("backdrop"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("keeps Tab inside after focus leaves the panel for the backdrop", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Open" }));
    const dialog = screen.getByRole("dialog", { name: "Title" });
    await user.click(screen.getByTestId("backdrop"));
    expect(dialog.contains(document.activeElement)).toBe(false);
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "First" }));
    await user.click(screen.getByTestId("backdrop"));
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Field" }));
  });

  it("pulls focus back into the panel when it moves outside", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const opener = screen.getByRole("button", { name: "Open" });
    await user.click(opener);
    const dialog = screen.getByRole("dialog", { name: "Title" });
    opener.focus();
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it("stops listening for Escape after it closes", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const { rerender } = render(
      <Dialog isOpen onClose={onClose}>
        <DialogTitle>Title</DialogTitle>
      </Dialog>,
    );
    rerender(
      <Dialog isOpen={false} onClose={onClose}>
        <DialogTitle>Title</DialogTitle>
      </Dialog>,
    );
    await user.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
  });
});
