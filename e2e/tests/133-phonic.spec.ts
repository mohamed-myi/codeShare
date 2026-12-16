import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { correction, wav } from "../../apps/server/src/services/voice/phonic/__tests__/wav";
import {
  createRoom,
  goToProblems,
  readEditorCode,
  resetTestState,
  selectProblem,
  setEditorCode,
} from "../support/app";

async function solver({ page, request }: { page: Page; request: APIRequestContext }) {
  await resetTestState(request);
  await createRoom(page, { displayName: "Alice" });
  await goToProblems(page);
  await selectProblem(page, "two-sum");
  await expect.poll(() => readEditorCode(page)).toContain("def twoSum");
  await page.goto(`${page.url()}?voiceLab=1`);
  const lab = page.getByRole("region", { name: "Voice comparison" });
  await lab.getByLabel("Voice architecture").selectOption("phonic");
  await expect(lab).toContainText("Offline");
  await expect(lab.getByRole("checkbox")).not.toBeChecked();
  return lab;
}

test("Phonic offline streams a correction, clears playback and exports timings", async ({
  page,
  request,
}) => {
  const lab = await solver({ page, request });
  await lab
    .getByLabel("Replay WAV")
    .setInputFiles({ name: "test.wav", mimeType: "audio/wav", buffer: wav(correction) });
  const click = (name: string) => lab.getByRole("button", { name, exact: true }).click();
  await click("Start voice trial");
  await expect(lab).toContainText("map");
  await expect(lab).toContainText("Playing audio");
  await click("Mute");
  await click("Unmute");
  await setEditorCode(
    page,
    "class Solution:\n    def twoSum(self, nums, target):\n        # codeshare-stub:pass-all\n        return [0, 1]\n",
  );
  await page.getByTestId("run-code-button").click();
  await expect(lab).toContainText("latest run", { timeout: 10000 });
  await expect(lab).toContainText("Playing audio");
  await click("Interrupt");
  await expect(lab).not.toContainText("Playing audio");
  await click("Stop");
  const data = decodeURIComponent(
    (await lab.getByText("Export timings").getAttribute("href")) ?? "",
  );
  for (const kind of ["sound", "speechStart", "speechEnd", "run", "silenced", "candidateCaption"])
    expect(data).toContain(`"kind":"${kind}"`);
  expect(data).not.toMatch(/twoSum|map|sorting|audio_chunk|ticket/);
  expect(data).toContain('"mode":"offline"');
  const report = JSON.parse(data.slice(data.indexOf("{")));
  expect(report.metrics.answerMs).toEqual([]);
  expect(report.metrics.earlyStarts).toBe(2);
  expect(report.metrics.yieldMs).toHaveLength(1);
  console.log(
    JSON.stringify({ scenario: report.scenario, ...report.metrics, marks: report.marks }),
  );
  await click("Start voice trial");
  await click("Stop");
  await expect(lab).toContainText("Stopped");
  await click("Start voice trial");
  await expect(lab).toContainText("Listening");
  await click("Stop");
});

for (const scenario of ["acknowledge", "interrupt"] as const) {
  test(`Phonic offline during playout ${scenario}`, async ({ page, request }) => {
    const lab = await solver({ page, request });
    await lab.getByLabel("Scenario").selectOption(scenario);
    const wait = scenario === "interrupt";
    const cue: [number, number][] = wait
      ? [
          [2400, 300],
          [400, 500],
          [0, 500],
        ]
      : [
          [2000, 180],
          [0, 300],
        ];
    await lab.getByLabel("Replay WAV").setInputFiles({
      name: "cue.wav",
      mimeType: "audio/wav",
      buffer: wav([...correction, ...cue]),
    });
    await lab.getByRole("button", { name: "Start voice trial" }).click();
    await expect(lab).toContainText("Playing audio");
    if (wait) {
      await expect(lab).toContainText("sorting affect");
      await expect(lab).toContainText("Playing audio");
    } else {
      await expect(lab).toContainText("mm-hmm");
      await expect(lab).not.toContainText("Playing audio");
    }
    await lab.getByRole("button", { name: "Stop", exact: true }).click();
    const data = decodeURIComponent(
      (await lab.getByText("Export timings").getAttribute("href")) ?? "",
    );
    const { marks } = JSON.parse(data.slice(data.indexOf("{"))) as {
      marks: { kind: string; ms: number }[];
    };
    const first = (kind: string) => marks.find((m) => m.kind === kind)?.ms ?? -1;
    const onset = marks.filter((m) => m.kind === "speechStart")[1].ms;
    const end = first("silenced");
    expect(first("sound")).toBeGreaterThan(0);
    expect(onset).toBeGreaterThan(first("sound"));
    expect(end).toBeGreaterThanOrEqual(onset);
    expect(marks.filter((m) => m.kind === "sound")).toHaveLength(wait ? 2 : 1);
    if (wait) expect(end - first("sound")).toBeLessThan(900);
    else expect(end - first("sound")).toBeGreaterThan(900);
    console.log(JSON.stringify({ scenario, marks }));
  });
}
