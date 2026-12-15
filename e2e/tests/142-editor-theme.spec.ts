import { expect, test } from "@playwright/test";
import { presenceColor } from "../../apps/client/src/lib/presenceColor";
import {
  createRoom,
  goToSolver,
  joinRoom,
  openThemedPage,
  readEditorCode,
  resetTestState,
  selectProblem,
} from "../support/app";
import { checkColor, expectColor } from "../support/colors";

test("Monaco follows device changes and retains the document, selection and partner cursor", async ({
  page,
  browser,
  request,
}) => {
  await resetTestState(request);
  await page.emulateMedia({ colorScheme: "light" });
  const partner = await openThemedPage(browser, "light");
  try {
    const room = await createRoom(page, { displayName: "Alice" });
    await joinRoom(partner, room, "Bob");
    await selectProblem(page, "two-sum");
    await goToSolver(partner);
    const background = page.locator(".monaco-editor .monaco-editor-background").first();
    await expectColor(background, "background-color", "#ffffff");
    for (const client of [page, partner]) {
      await expect.poll(async () => (await readEditorCode(client)).length).toBeGreaterThan(0);
      await client
        .locator(".monaco-editor .view-lines")
        .first()
        .click({ position: { x: 36, y: 10 } });
      await client.keyboard.press("Control+A");
      if (client === page) {
        await expectColor(
          page.locator(".monaco-editor .selected-text").first(),
          "background-color",
          "#18181B1F",
        );
        await page.keyboard.type("return 12345");
        await expect.poll(() => readEditorCode(partner)).toBe("return 12345");
      }
    }
    const cursor = page.locator(".remote-cursor").first();
    const label = page.locator(".remote-cursor-label").filter({ hasText: "Bob" });
    const color = await page.evaluate(
      (token) => getComputedStyle(document.documentElement).getPropertyValue(token),
      presenceColor("Bob"),
    );
    await expectColor(label, "background-color", color);
    await expectColor(label, "color", "#ffffff");
    await expect(cursor).toBeAttached();
    checkColor(await cursor.evaluate((el) => getComputedStyle(el).borderLeftColor), color);
    await expectColor(
      page.locator(".remote-selection").first(),
      "background-color",
      `${color.trim()}47`,
    );
    await page.emulateMedia({ colorScheme: "dark" });
    await expectColor(background, "background-color", "#09090b");
    expect(await readEditorCode(page)).toBe("return 12345");
    await expect(cursor).toBeAttached();
  } finally {
    await partner.close();
  }
});
