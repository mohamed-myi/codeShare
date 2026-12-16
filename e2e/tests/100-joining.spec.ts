import { expect, type Page, test } from "@playwright/test";
import { createRoom, joinRoom, openSessionPage, resetTestState } from "../support/app";

test.beforeEach(async ({ request }) => resetTestState(request));

test("a session URL for a missing room replaces the shell", async ({ browser }) => {
  const page = await openSessionPage(browser, "abc-xyz", { displayName: "Guest" });
  await expect(page.getByRole("heading", { name: "Room not found" })).toBeVisible();
  await expect(page.getByRole("alert")).toContainText("This room doesn't exist or has closed.");
  await expect(page.getByTestId("room-header")).toBeHidden();
  await page.close();
});
test("a session link cannot join a full room", async ({ browser, page }) => {
  const code = await createRoom(page, { displayName: "Alice" });
  const bob = await browser.newPage();
  await joinRoom(bob, code, "Bob");
  const guest = await openSessionPage(browser, code, { displayName: "Guest" });
  await expect(guest.getByRole("heading", { name: "This room is full" })).toBeVisible();
  await expect(guest.getByRole("alert")).toContainText(
    "Ask your partner for a new invite, or create a room.",
  );
  await expect(guest.getByTestId("reconnecting-banner")).toBeHidden();
  await guest.close();
  await bob.close();
});
test("the Room code field accepts a pasted invite URL", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");
  await page.getByTestId("tab-join").click();
  const field = page.getByTestId("room-code-input");
  await page.evaluate(() =>
    navigator.clipboard.writeText("https://codeshare.example.com/room/ZZQ-ZZQ/session?x=1"),
  );
  await field.press("Control+v");
  await expect(field).toHaveValue("zzq-zzq");
});

async function expectSkipNext(page: Page) {
  await expect(page.locator("#page-start")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
}
test("the next Tab reaches Skip after leaving Not found", async ({ page }) => {
  await page.goto("/no-page");
  await page.getByRole("link", { name: "Go to Home" }).click();
  await expect(page.getByTestId("home-page")).toBeVisible();
  await expectSkipNext(page);
});
test("the next Tab reaches Skip after a Join page retry", async ({ page }) => {
  await page.route("**/api/rooms/abc-xyz", (route) => route.fulfill({ status: 503 }));
  await page.goto("/room/abc-xyz");
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  await page.unroute("**/api/rooms/abc-xyz");
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByRole("heading", { name: "Room not found" })).toBeVisible();
  await expectSkipNext(page);
});
test("the next Tab reaches Skip after invite login", async ({ page }) => {
  // A lazy route can remount the gate and recheck the new session.
  let authenticated = false;
  await page.route("**/api/access/session", (route) => route.fulfill({ json: { authenticated } }));
  await page.route("**/api/access/login", (route) => {
    authenticated = route.request().postDataJSON().code === "test";
    return route.fulfill({ json: { authenticated } });
  });
  await page.goto("/");
  await page.getByLabel("Invite code").fill("test");
  await page.getByRole("button", { name: "Enter" }).click();
  await expect(page.getByTestId("home-page")).toBeVisible();
  await expectSkipNext(page);
});
