import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { SkipLink } from "../components/SkipLink.js";

describe("SkipLink", () => {
  it("keeps an existing tabindex on main and focuses only the first main", async () => {
    const user = userEvent.setup();
    render(
      <>
        <SkipLink />
        <main tabIndex={0}>first</main>
        <main>second</main>
      </>,
    );

    await user.click(screen.getByRole("link", { name: "Skip to content" }));

    const [first, second] = screen.getAllByRole("main");
    expect(first).toHaveFocus();
    expect(first).toHaveAttribute("tabindex", "0");
    expect(second).not.toHaveAttribute("tabindex");
  });

  it("does nothing when the page has no main element yet", async () => {
    const user = userEvent.setup();
    render(<SkipLink />);
    const link = screen.getByRole("link", { name: "Skip to content" });

    await user.click(link);

    expect(link).toHaveFocus();
    expect(window.location.hash).toBe("");
  });
});
