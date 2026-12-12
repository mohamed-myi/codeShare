// Cleanup group c2: notices, dialogs, results and the import dialog.
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { Dialog, DialogTitle } from "../components/Dialog.tsx";
import { ImportDialog } from "../components/ImportDialog.tsx";
import { NoticeCard, NoticeStack } from "../components/NoticeStack.tsx";
import { ResultsPanel } from "../components/ResultsPanel.tsx";

describe("entry 1: notice cards let clicks through except on their buttons", () => {
  it("keeps the card pointer-events-none with a dismiss button", () => {
    render(<NoticeCard kind="error" text="Failed" onDismiss={vi.fn()} testId="card" />);

    const card = screen.getByTestId("card");
    expect(card).toHaveClass("pointer-events-none");
    expect(card).not.toHaveClass("pointer-events-auto");
    expect(screen.getByRole("button", { name: "Dismiss notice" })).toHaveClass(
      "pointer-events-auto",
    );
  });

  it("keeps the card pointer-events-none with an action button", () => {
    render(
      <NoticeCard
        kind="info"
        text="Reset"
        action={{ label: "Undo", onClick: vi.fn() }}
        testId="card"
      />,
    );

    expect(screen.getByTestId("card")).toHaveClass("pointer-events-none");
    expect(screen.getByRole("button", { name: "Undo" })).toHaveClass("pointer-events-auto");
  });
});

function renderStack() {
  return render(
    <NoticeStack
      alertRef={() => {}}
      politeRef={() => {}}
      alerts={null}
      polite={null}
      hasAlerts={true}
    />,
  );
}

describe("entry 11: notices sit below dialogs", () => {
  it("uses z-[15], not z-50", () => {
    renderStack();

    const stack = screen.getByTestId("notice-stack");
    expect(stack).toHaveClass("z-[15]");
    expect(stack).not.toHaveClass("z-50");
  });
});

describe("entry 14: each live region reads only the new notice", () => {
  it("sets aria-atomic=false on the alert and status regions", () => {
    renderStack();

    const stack = screen.getByTestId("notice-stack");
    const alert = stack.querySelector('[role="alert"]');
    const status = stack.querySelector('[role="status"]');
    expect(alert).toHaveAttribute("aria-atomic", "false");
    expect(status).toHaveAttribute("aria-atomic", "false");
  });
});

describe("entry 7: the Status link in a runner error opens a new tab", () => {
  it("has target=_blank and rel=noopener noreferrer", () => {
    render(
      <MemoryRouter>
        <ResultsPanel
          executionResult={null}
          executionInProgress={false}
          lastError={null}
          isRunnerUnavailable
        />
      </MemoryRouter>,
    );

    const link = screen.getByRole("link", { name: "Status" });
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });
});

describe("entry 12: the running status is announced", () => {
  it("puts the running text inside a role=status element", () => {
    render(
      <ResultsPanel
        executionResult={null}
        executionInProgress
        lastError={null}
        executionStartedBy={{ displayName: "Alex", executionType: "run" }}
      />,
    );

    const text = screen.getByText("Alex is running visible tests...");
    expect(text.closest('[role="status"]')).not.toBeNull();
  });
});

describe("entry 13: import status regions", () => {
  function renderImport(importStatus: Parameters<typeof ImportDialog>[0]["importStatus"]) {
    return render(
      <ImportDialog
        isOpen
        onClose={vi.fn()}
        onSubmit={vi.fn()}
        importStatus={importStatus}
        disabledReason={null}
      />,
    );
  }

  it("mounts an empty status region before any import status", () => {
    renderImport(null);

    const region = screen.getByTestId("import-status-region");
    expect(region).toHaveAttribute("role", "status");
    expect(region).toBeEmptyDOMElement();
    expect(screen.queryByTestId("import-status-message")).toBeNull();
  });

  it("puts progress text inside the mounted status region", () => {
    const { rerender } = renderImport(null);
    const region = screen.getByTestId("import-status-region");

    rerender(
      <ImportDialog
        isOpen
        onClose={vi.fn()}
        onSubmit={vi.fn()}
        importStatus={{ status: "scraping" }}
        disabledReason={null}
      />,
    );

    expect(screen.getByTestId("import-status-region")).toBe(region);
    expect(within(region).getByTestId("import-status-message")).toHaveTextContent(
      "Importing from LeetCode...",
    );
  });

  it("puts failure text in its own role=alert element with the test id", () => {
    renderImport({ status: "failed", message: "Problem not found." });

    const message = screen.getByTestId("import-status-message");
    expect(message).toHaveAttribute("role", "alert");
    expect(message).toHaveTextContent("Problem not found.");
    expect(screen.getByTestId("import-status-region")).toBeEmptyDOMElement();
  });
});

describe("entry 8: with 2 dialogs open, only the top one handles keys", () => {
  function TwoDialogs() {
    const [isFirstOpen, setIsFirstOpen] = useState(true);
    const [isSecondOpen, setIsSecondOpen] = useState(false);
    return (
      <>
        <Dialog isOpen={isFirstOpen} onClose={() => setIsFirstOpen(false)} testId="first">
          <DialogTitle>First</DialogTitle>
          <button type="button" onClick={() => setIsSecondOpen(true)}>
            Open second
          </button>
          <button type="button">First other</button>
        </Dialog>
        <Dialog isOpen={isSecondOpen} onClose={() => setIsSecondOpen(false)} testId="second">
          <DialogTitle>Second</DialogTitle>
          <button type="button">Second A</button>
          <button type="button">Second B</button>
        </Dialog>
      </>
    );
  }

  it("closes only the top dialog on Escape, then the lower one on the next Escape", async () => {
    const user = userEvent.setup();
    render(<TwoDialogs />);

    await user.click(screen.getByRole("button", { name: "Open second" }));
    expect(screen.getByTestId("second")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("second")).toBeNull();
    expect(screen.getByTestId("first")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("first")).toBeNull();
  });

  it("moves Tab only between the top dialog's controls", async () => {
    const user = userEvent.setup();
    render(<TwoDialogs />);

    await user.click(screen.getByRole("button", { name: "Open second" }));
    const a = screen.getByRole("button", { name: "Second A" });
    const b = screen.getByRole("button", { name: "Second B" });
    expect(a).toHaveFocus();

    await user.tab();
    expect(b).toHaveFocus();
    await user.tab();
    expect(a).toHaveFocus();
    await user.tab({ shift: true });
    expect(b).toHaveFocus();
  });

  it("returns focus to the opener in the lower dialog when the top one closes", async () => {
    const user = userEvent.setup();
    render(<TwoDialogs />);

    const opener = screen.getByRole("button", { name: "Open second" });
    await user.click(opener);
    await user.keyboard("{Escape}");

    expect(opener).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "First other" })).toHaveFocus();
  });
});
