import { createHash, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { type Mark, scenarios } from "../../apps/client/src/voice/trials";
import {
  createRoom,
  goToProblems,
  readEditorCode,
  resetTestState,
  selectProblem,
  setEditorCode,
} from "../support/app";
import { wav } from "../support/cascade";

test.use({ trace: "off", screenshot: "off" });
test("offline cascade protocol matrix through solver", async ({ page, request }) => {
  test.setTimeout(200000);
  let heard = 0;
  page.on("websocket", (socket) =>
    socket.on("framesent", ({ payload }) => {
      if (
        typeof payload === "string" &&
        payload.includes('"cascade"') &&
        payload.includes('"kind":"heard"')
      )
        heard++;
    }),
  );
  await resetTestState(request);
  await createRoom(page, { displayName: "Alice" });
  await goToProblems(page);
  await selectProblem(page, "two-sum");
  await expect.poll(() => readEditorCode(page)).toContain("def twoSum");
  await page.goto(page.url() + "?voiceLab=1");
  await expect.poll(() => readEditorCode(page)).toContain("def twoSum");
  const starter = await readEditorCode(page);
  const lab = page.getByRole("region", { name: "Voice comparison" });
  await lab.getByLabel("Voice architecture").selectOption("cascade");
  for (const { id } of [...scenarios].sort(
    (a, b) => Number(a.id === "quiet") - Number(b.id === "quiet"),
  )) {
    await test.step(id, async () => {
      if ((await readEditorCode(page)) !== starter) {
        await page.evaluate((value) => window.__codeshareEditor?.setValue(value), starter);
        await expect.poll(() => readEditorCode(page)).toBe(starter);
      }
      await lab.getByLabel("Scenario").selectOption(id);
      const buffer = wav(id);
      const trial = randomUUID();
      const sha256 = createHash("sha256").update(buffer).digest("hex");
      console.log("fixture", JSON.stringify({ trial, id, sha256 }));
      await lab
        .getByLabel("Replay WAV")
        .setInputFiles({ name: "trial.wav", mimeType: "audio/wav", buffer });
      heard = 0;
      await lab.getByText("Start voice trial").click();
      await expect(lab).toContainText("Listening", { timeout: 15000 });
      if (id === "edit") {
        await expect(lab).toContainText("early starts");
        await expect(lab).toContainText("1 early starts");
        await setEditorCode(
          page,
          "class Solution:\n    def twoSum(self, nums, target):\n        pass\n",
        );
        await setEditorCode(
          page,
          "class Solution:\n    def twoSum(self, nums, target):\n        # codeshare-stub:pass-all\n        pass\n",
        );
        await page.getByTestId("run-code-button").click();
        await expect(lab).toContainText("latest run", { timeout: 10000 });
      }
      if (id === "quiet") {
        await expect(lab).toContainText("quiet for a minute");
        for (let i = 0; i < 6; i++) {
          await page.evaluate(
            (value) => window.__codeshareEditor?.setValue(value),
            starter + "\n# " + i,
          );
          await expect(lab).toContainText("Revision " + (i + 1));
          await page.waitForTimeout(9900);
          await expect(lab).toContainText("0 answers");
        }
      }
      await expect.poll(() => heard, { timeout: id === "quiet" ? 50000 : 16000 }).toBe(1);
      if (id === "identifier") await expect(lab).toContainText("seen_ids affect your O(n log n)");
      if (id === "correction" || id === "interrupt")
        await expect(lab).toContainText("map represent");
      if (id === "clarify") await expect(lab).toContainText("exactly one solution");
      await lab.getByText("Stop", { exact: true }).click();
      const url = decodeURIComponent(
        (await lab.getByText("Export timings").getAttribute("href")) ?? "",
      );
      const { marks, metrics }: { marks: Mark[]; metrics: unknown } = JSON.parse(
        url.slice(url.indexOf(",") + 1),
      );
      const times = (kind: Mark["kind"]) => marks.filter((m) => m.kind === kind).map((m) => m.ms);
      console.log(
        "stub",
        JSON.stringify({
          trial,
          metrics,
          onsets: times("speechStart"),
          ends: times("speechEnd"),
          sound: times("sound"),
          stop: times("silenced"),
          coach: times("analysisEnd").map((end, i) => end - times("analysisStart")[i]),
        }),
      );
      expect(times("fault")).toHaveLength(0);
      expect(times("sound")).toHaveLength(id === "interrupt" ? 2 : 1);
      expect(times("silenced")).toHaveLength(id === "interrupt" ? 2 : 1);
      if (id === "correction")
        expect(times("analysisStart")[0]).toBeLessThan(times("speechEnd")[0]);
    });
  }
});
