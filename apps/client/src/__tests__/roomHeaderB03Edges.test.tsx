// Edge cases for b03-room-header beyond the locked acceptance tests: the avatar initial of a
// padded name, Home and End in a menu without people lines, and End skipping no items.

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { HeaderMenu } from "../components/HeaderMenu.tsx";
import { avatarInitial, PersonAvatar } from "../components/PersonAvatar.tsx";

describe("PersonAvatar", () => {
  it("takes the initial after leading spaces", () => {
    expect(avatarInitial("  zoe")).toBe("Z");
    expect(avatarInitial("")).toBe("");
  });

  it("keeps a whole surrogate pair as the initial", () => {
    expect(avatarInitial("𝒜lice")).toBe("𝒜");
  });

  it("puts the label in the accessible name and the tooltip", () => {
    render(<PersonAvatar name="  zoe" label="zoe, offline" isConnected={false} />);
    const avatar = screen.getByRole("img", { name: "zoe, offline" });
    expect(avatar).toHaveAttribute("title", "zoe, offline");
    expect(avatar.textContent).toBe("Z");
  });
});

describe("HeaderMenu Home and End", () => {
  const items = ["One", "Two", "Three"].map((label) => ({ label, onSelect: vi.fn() }));

  it("moves to the last and first item without people lines and keeps the menu open", async () => {
    const user = userEvent.setup();
    render(<HeaderMenu items={items} />);
    await user.click(screen.getByRole("button", { name: "Room menu" }));
    const menu = screen.getByRole("menu", { name: "Room menu" });
    const menuItems = within(menu).getAllByRole("menuitem");

    await user.keyboard("{End}");
    expect(document.activeElement).toBe(menuItems[2]);
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(menuItems[2]);
    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(menuItems[0]);
    expect(screen.getByRole("menu", { name: "Room menu" })).toBeInTheDocument();
    for (const item of items) expect(item.onSelect).not.toHaveBeenCalled();
  });

  it("renders the people lines between the label and the menu", async () => {
    const user = userEvent.setup();
    render(<HeaderMenu items={items} label="Collaboration" people={<p>Alice</p>} />);
    await user.click(screen.getByRole("button", { name: "Room menu" }));
    const menu = screen.getByRole("menu", { name: "Room menu" });
    const person = screen.getByText("Alice");
    expect(menu.contains(person)).toBe(false);
    expect(
      screen.getByTestId("header-menu-label").compareDocumentPosition(person) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(person.compareDocumentPosition(menu) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
