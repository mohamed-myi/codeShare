import { expect, type Locator, test } from "@playwright/test";
import { createRoom, joinRoom, openThemedPage, resetTestState } from "../support/app";
import { expectColor } from "../support/colors";

async function checkSize(toggle: Locator) {
  const box = await toggle.boundingBox();
  expect(box?.height).toBeGreaterThanOrEqual(24);
  expect(box?.width).toBeGreaterThanOrEqual(24);
}

test("Home remembers a keyboard or pointer choice", async ({ page }) => {
  await page.goto("/");
  const toggle = page.getByRole("button", { name: "Dark mode" });
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 800 });
    await checkSize(toggle);
  }
  await toggle.click();
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Space");
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  expect(await page.evaluate(() => localStorage.getItem("codeshare:theme"))).toBe("light");
  await page.reload();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expectColor(page.locator("body"), "background-color", "#ffffff");
});

test("theme changes stay local to the browser, including the compact menu", async ({
  page,
  browser,
  request,
}) => {
  await resetTestState(request);
  const partner = await browser.newPage();
  const sends: string[] = [];
  page.on("request", (req) => sends.push(req.url()));
  page.on("websocket", (socket) =>
    socket.on("framesent", (frame) => sends.push(String(frame.payload))),
  );
  try {
    const room = await createRoom(page, { displayName: "Alice" });
    await joinRoom(partner, room, "Bob");
    await expect(page.getByTestId("room-header").getByText("Bob", { exact: true })).toBeVisible();
    const toggle = page.getByRole("button", { name: "Dark mode" });
    await checkSize(toggle);
    sends.length = 0;
    await toggle.click();
    await expect(toggle).toBeFocused();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await expect(partner.locator("html")).toHaveAttribute("data-theme", "dark");
    expect(sends).toEqual([]);
    await page.setViewportSize({ width: 375, height: 800 });
    await expect(toggle).toHaveCount(0);
    await page.getByRole("button", { name: "Room menu" }).click();
    const item = page.getByRole("menuitemcheckbox", { name: "Dark mode" });
    await expect(item).toHaveAttribute("aria-checked", "false");
    await page.keyboard.press("End");
    await expect(item).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(item).toHaveAttribute("aria-checked", "true");
    await expect(item).toBeFocused();
    await page.keyboard.press("Space");
    await expect(item).toHaveAttribute("aria-checked", "false");
    await item.click();
    await expect(item).toBeFocused();
    await expect(item).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowUp");
    await expect(item).toBeFocused();
    expect(await page.evaluate(() => localStorage.getItem("codeshare:theme"))).toBe("dark");
  } finally {
    await partner.close();
  }
});
test("public and join pages follow the saved theme without a toggle", async ({
  browser,
  request,
}) => {
  await resetTestState(request);
  const host = await browser.newPage();
  const page = await openThemedPage(browser, "light");
  try {
    const room = await createRoom(host, { displayName: "Alice" });
    for (const route of ["/status", "/privacy", "/terms", "/bad-path", `/room/${room}`]) {
      await page.goto(route);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expectColor(page.locator("body"), "background-color", "#ffffff");
      await expect(page.getByRole("button", { name: "Dark mode" })).toHaveCount(0);
    }
  } finally {
    await page.close();
    await host.close();
  }
});
