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
        <main>first</main>
        <main>second</main>
      </>,
    );
    // A value other than the -1 the link would set, so a lost tabindex shows. Set here because
    // the a11y lint rejects tabIndex={0} on main in JSX.
    screen.getAllByRole("main")[0]?.setAttribute("tabindex", "0");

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
