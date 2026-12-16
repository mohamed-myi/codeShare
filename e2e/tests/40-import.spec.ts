import { expect, test } from "@playwright/test";
import { SocketEvents } from "../../packages/shared/src/events";
import {
  buildImportedProblemUrl,
  createRoom,
  getStubJournal,
  goToProblems,
  goToSolver,
  importedProblemTitle,
  importProblem,
  resetTestState,
  uniqueImportSlug,
} from "../support/app";
import {
  connectRoomClient,
  createRoomViaApi,
  type RoomSocket,
  waitForImportStatus,
} from "../support/roomSocket";

async function importOverSocket(client: RoomSocket, slug: string) {
  const status = waitForImportStatus(client);
  client.emit(SocketEvents.PROBLEM_IMPORT, { leetcodeUrl: buildImportedProblemUrl(slug) });
  return status;
}

test.describe("MVP import flows", () => {
  test.beforeEach(async ({ request }) => {
    await resetTestState(request);
  });

  test("imports a LeetCode problem and shows source attribution", async ({ page, request }) => {
    const slug = uniqueImportSlug("e2e-import");
    await createRoom(page, { displayName: "Alice" });
    await goToProblems(page);
    await importProblem(page, buildImportedProblemUrl(slug));

    await goToSolver(page);
    await expect(page.getByTestId("problem-title")).toHaveText(importedProblemTitle(slug));
    await expect(page.getByText(/problem sourced from/i)).toBeVisible();

    const journal = await getStubJournal(request);
    expect(journal.leetcode).toHaveLength(1);
    expect(journal.leetcode[0].slug).toBe(slug);
  });

  test("persists imported problems for fresh rooms and sessions", async ({ browser, page }) => {
    const slug = uniqueImportSlug("e2e-persisted");
    await createRoom(page, { displayName: "Alice" });
    await goToProblems(page);
    await importProblem(page, buildImportedProblemUrl(slug));
    await goToSolver(page);
    await expect(page.getByTestId("problem-title")).toHaveText(importedProblemTitle(slug));

    const secondRoom = await browser.newPage();
    await createRoom(secondRoom, { displayName: "Bob" });
    await goToProblems(secondRoom);
    await secondRoom.getByLabel("Search problems").fill(importedProblemTitle(slug));
    await expect(secondRoom.getByTestId(`problem-option-${slug}`)).toBeVisible();
    await secondRoom.close();
  });

  test("gates the per-room and global import limits", async ({ page, request }) => {
    const roomSlugs = [
      uniqueImportSlug("room-cap-1"),
      uniqueImportSlug("room-cap-2"),
      uniqueImportSlug("room-cap-3"),
      uniqueImportSlug("room-cap-4"),
    ];
    await createRoom(page, { displayName: "Alice" });
    await goToProblems(page);

    for (const slug of roomSlugs.slice(0, 3)) {
      await importProblem(page, buildImportedProblemUrl(slug));
      await expect(page.getByTestId("problem-title")).toHaveText(importedProblemTitle(slug));
      await goToProblems(page);
    }
    await importProblem(page, {
      url: buildImportedProblemUrl(roomSlugs[3]),
      expectedError: "Session import limit",
    });
    await expect(page.getByTestId("import-status-message")).toContainText("Session import limit");

    // Other rooms import from Node: browsers can't forward a client IP on a WebSocket handshake.
    const clients: RoomSocket[] = [];
    try {
      for (let roomIndex = 0; roomIndex < 3; roomIndex += 1) {
        const roomCode = await createRoomViaApi(request, `User ${roomIndex}`);
        const client = await connectRoomClient(
          roomCode,
          `User ${roomIndex}`,
          `198.51.100.${roomIndex + 10}`,
        );
        clients.push(client);
        for (let importIndex = 0; importIndex < 3; importIndex += 1) {
          const slug = uniqueImportSlug(`global-cap-${roomIndex}-${importIndex}`);
          await expect(importOverSocket(client, slug)).resolves.toMatchObject({ status: "saved" });
        }
      }

      const finalRoom = await createRoomViaApi(request, "Global Limit");
      const finalClient = await connectRoomClient(finalRoom, "Global Limit", "198.51.100.250");
      clients.push(finalClient);
      await expect(
        importOverSocket(finalClient, uniqueImportSlug("global-cap-overflow")),
      ).resolves.toMatchObject({
        status: "failed",
        message: expect.stringContaining("Daily import limit reached"),
      });
    } finally {
      for (const client of clients) client.disconnect();
    }
  });
});
