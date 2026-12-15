import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { Select } from "../components/Select.tsx";
import { HomePage } from "../pages/HomePage.js";

function renderHomePage() {
  return render(
    <MemoryRouter>
      <HomePage />
    </MemoryRouter>,
  );
}

describe("Home tabs keyboard edge cases", () => {
  it("only the selected tab is in the tab order", async () => {
    renderHomePage();
    const create = screen.getByRole("tab", { name: "Create room" });
    const join = screen.getByRole("tab", { name: "Join room" });
    expect(create.tabIndex).toBe(0);
    expect(join.tabIndex).toBe(-1);
    await userEvent.setup().click(join);
    expect(create.tabIndex).toBe(-1);
    expect(join.tabIndex).toBe(0);
  });

  it("arrow keys select the tab they move to and wrap around", async () => {
    renderHomePage();
    const user = userEvent.setup();
    const create = screen.getByRole("tab", { name: "Create room" });
    create.focus();
    await user.keyboard("{ArrowLeft}");
    const join = screen.getByRole("tab", { name: "Join room" });
    expect(join).toHaveFocus();
    expect(join.getAttribute("aria-selected")).toBe("true");
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "Create room" })).toHaveFocus();
  });

  it("Home and End move to the first and last tab", async () => {
    renderHomePage();
    const user = userEvent.setup();
    screen.getByRole("tab", { name: "Create room" }).focus();
    await user.keyboard("{End}");
    expect(screen.getByRole("tab", { name: "Join room" })).toHaveFocus();
    await user.keyboard("{Home}");
    expect(screen.getByRole("tab", { name: "Create room" })).toHaveFocus();
  });

  it("the tabpanel is labelled by the selected tab", () => {
    renderHomePage();
    expect(screen.getByRole("tabpanel", { name: "Create room" })).toBeInTheDocument();
  });
});

describe("Select option descriptions", () => {
  it("keeps the label as the option name and links the description", () => {
    render(
      <Select
        ariaLabel="Pick"
        value="a"
        onChange={() => {}}
        options={[
          { value: "a", label: "Alpha", description: "First letter" },
          { value: "b", label: "Beta" },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole("combobox", { name: "Pick" }));
    const alpha = screen.getByRole("option", { name: "Alpha" });
    expect(alpha).toHaveAccessibleDescription("First letter");
    const beta = screen.getByRole("option", { name: "Beta" });
    expect(beta.getAttribute("aria-describedby")).toBeNull();
  });
});

it("keeps focus on Home's theme toggle after a Space press", async () => {
  renderHomePage();
  const toggle = screen.getByRole("button", { name: "Dark mode", pressed: true });
  toggle.focus();
  await userEvent.setup().keyboard(" ");
  expect(toggle).toHaveFocus();
  expect(toggle).toHaveAttribute("aria-pressed", "false");
});
