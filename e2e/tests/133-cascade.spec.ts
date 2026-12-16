import { expect, test } from "@playwright/test";
import {
  createRoom,
  goToProblems,
  readEditorCode,
  resetTestState,
  selectProblem,
  setEditorCode,
} from "../support/app";

import { wav } from "../support/cascade";

test("cascade corrects before audible playout and exports timings only", async ({
  page,
  request,
}) => {
  await resetTestState(request);
  await createRoom(page, { displayName: "Alice" });
  await goToProblems(page);
  await selectProblem(page, "two-sum");
  await expect.poll(() => readEditorCode(page)).toContain("def twoSum");
  await page.goto(page.url() + "?voiceLab=1");
  const lab = page.getByRole("region", { name: "Voice comparison" });
  await lab.getByLabel("Voice architecture").selectOption("cascade", { timeout: 4000 });
  await expect(lab).toContainText("Offline");
  await lab
    .getByLabel("Replay WAV")
    .setInputFiles({ name: "trial.wav", mimeType: "audio/wav", buffer: wav() });
  await lab.getByText("Start voice trial").click();
  await expect(lab).toContainText(/sorting/);
  await expect(lab).toContainText(/map/);
  await expect(lab).toContainText("1 answers", { timeout: 10000 });
  await lab.getByText("Interrupt", { exact: true }).click();
  await lab.getByText("Mute", { exact: true }).click();
  await lab.getByText("Unmute").click();
  await setEditorCode(
    page,
    "class Solution:\n    def twoSum(self, nums, target):\n        # codeshare-stub:pass-all\n        return [0,1]\n",
  );
  await page.getByTestId("run-code-button").click();
  await expect.poll(async () => page.getByTestId("run-code-button").isEnabled()).toBe(true);
  await expect(page.getByText(/passed/i).first()).toBeVisible();
  await lab.getByText("Stop", { exact: true }).click();
  const data = decodeURIComponent(
    (await lab.getByText("Export timings").getAttribute("href")) ?? "",
  );
  for (const kind of [
    "run",
    "sound",
    "answer",
    "discarded",
    "silenced",
    "speechStart",
    "speechEnd",
  ])
    expect(data).toContain('"kind":"' + kind + '"');
  console.log("button", JSON.parse(data.slice(data.indexOf(",") + 1)).metrics);
  expect(data).not.toMatch(/sorting|map|twoSum|fault/);
});
