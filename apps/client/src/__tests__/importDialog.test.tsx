import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ImportDialog } from "../components/ImportDialog.tsx";
import { ICON_BUTTON_CLASS } from "../lib/iconButton.ts";

describe("ImportDialog", () => {
  // AC-L22a: an icon-only button is at least 24 px wide, not only 24 px high.
  it("gives the icon-only Close button the 24 by 24 px target", () => {
    render(
      <ImportDialog
        isOpen={true}
        onClose={vi.fn()}
        onSubmit={vi.fn()}
        importStatus={null}
        disabledReason={null}
      />,
    );

    const close = screen.getByRole("button", { name: "Close import dialog" });
    for (const name of ICON_BUTTON_CLASS.split(" ")) expect(close.classList).toContain(name);
  });

  it("submits a valid LeetCode URL", () => {
    const onSubmit = vi.fn();

    render(
      <ImportDialog
        isOpen={true}
        onClose={vi.fn()}
        onSubmit={onSubmit}
        importStatus={null}
        disabledReason={null}
      />,
    );

    fireEvent.change(screen.getByLabelText("LeetCode URL"), {
      target: { value: "https://leetcode.com/problems/two-sum/" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Import problem" }));

    expect(onSubmit).toHaveBeenCalledWith("https://leetcode.com/problems/two-sum/");
  });

  it("shows client-side validation for invalid URLs", () => {
    const onSubmit = vi.fn();

    render(
      <ImportDialog
        isOpen={true}
        onClose={vi.fn()}
        onSubmit={onSubmit}
        importStatus={null}
        disabledReason={null}
      />,
    );

    fireEvent.change(screen.getByLabelText("LeetCode URL"), {
      target: { value: "https://example.com/problems/two-sum/" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Import problem" }));

    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText("Paste a valid LeetCode problem URL.")).toBeDefined();
  });

  it("renders import progress and failure feedback", () => {
    const { rerender } = render(
      <ImportDialog
        isOpen={true}
        onClose={vi.fn()}
        onSubmit={vi.fn()}
        importStatus={{ status: "scraping" }}
        disabledReason={null}
      />,
    );

    expect(screen.getByText("Importing from LeetCode...")).toBeDefined();
    expect(screen.getByText("Importing...").closest("button")?.disabled).toBe(true);

    rerender(
      <ImportDialog
        isOpen={true}
        onClose={vi.fn()}
        onSubmit={vi.fn()}
        importStatus={{
          status: "failed",
          message: "Daily import limit reached. Please try again tomorrow.",
        }}
        disabledReason={null}
      />,
    );

    expect(
      screen.getByText("Daily import limit reached. Please try again tomorrow."),
    ).toBeDefined();
  });

  it("normalizes non-canonical URLs before submitting", () => {
    const onSubmit = vi.fn();

    render(
      <ImportDialog
        isOpen={true}
        onClose={vi.fn()}
        onSubmit={onSubmit}
        importStatus={null}
        disabledReason={null}
      />,
    );

    fireEvent.change(screen.getByLabelText("LeetCode URL"), {
      target: { value: "leetcode.com/problems/two-sum/description/" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Import problem" }));

    expect(onSubmit).toHaveBeenCalledWith("https://leetcode.com/problems/two-sum/");
  });

  it("shows a preview when input differs from canonical form", () => {
    render(
      <ImportDialog
        isOpen={true}
        onClose={vi.fn()}
        onSubmit={vi.fn()}
        importStatus={null}
        disabledReason={null}
      />,
    );

    fireEvent.change(screen.getByLabelText("LeetCode URL"), {
      target: { value: "leetcode.com/problems/two-sum/description/" },
    });

    expect(screen.getByTestId("import-url-preview").textContent).toBe(
      "Will import: https://leetcode.com/problems/two-sum/",
    );
  });

  it("does not show a preview when input is already canonical", () => {
    render(
      <ImportDialog
        isOpen={true}
        onClose={vi.fn()}
        onSubmit={vi.fn()}
        importStatus={null}
        disabledReason={null}
      />,
    );

    fireEvent.change(screen.getByLabelText("LeetCode URL"), {
      target: { value: "https://leetcode.com/problems/two-sum/" },
    });

    expect(screen.queryByTestId("import-url-preview")).toBeNull();
  });

  it("does not submit while imports are temporarily disabled", () => {
    const onSubmit = vi.fn();

    render(
      <ImportDialog
        isOpen={true}
        onClose={vi.fn()}
        onSubmit={onSubmit}
        importStatus={null}
        disabledReason="Import is unavailable while code is running."
      />,
    );

    fireEvent.change(screen.getByLabelText("LeetCode URL"), {
      target: { value: "https://leetcode.com/problems/two-sum/" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Import problem" }));

    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText("Import is unavailable while code is running.")).toBeDefined();
  });
  function renderWith(
    importStatus: Parameters<typeof ImportDialog>[0]["importStatus"],
    disabledReason: string | null = null,
  ) {
    return render(
      <ImportDialog
        isOpen={true}
        onClose={vi.fn()}
        onSubmit={vi.fn()}
        importStatus={importStatus}
        disabledReason={disabledReason}
      />,
    );
  }

  it("announces the validation error as an alert", () => {
    renderWith(null);
    fireEvent.change(screen.getByLabelText("LeetCode URL"), {
      target: { value: "not a url" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Import problem" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Paste a valid LeetCode problem URL.");
  });

  it("announces the disabled reason as an alert", () => {
    renderWith(null, "Import limit reached.");
    expect(screen.getByRole("alert")).toHaveTextContent("Import limit reached.");
  });

  it("announces a failed import as an alert", () => {
    renderWith({ status: "failed", message: "Problem not found." });
    expect(screen.getByRole("alert")).toHaveTextContent("Problem not found.");
    expect(screen.getByTestId("import-status-message")).toHaveTextContent("Problem not found.");
  });

  it("announces progress and success through a polite live region", () => {
    const { rerender } = renderWith({ status: "scraping" });
    expect(screen.getByRole("status")).toHaveTextContent("Importing from LeetCode...");
    expect(screen.queryByRole("alert")).toBeNull();
    rerender(
      <ImportDialog
        isOpen={true}
        onClose={vi.fn()}
        onSubmit={vi.fn()}
        importStatus={{ status: "saved" }}
        disabledReason={null}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Problem imported and loaded.");
  });
});
