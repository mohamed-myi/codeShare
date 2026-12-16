import { createHash, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import {
  createRoom,
  goToProblems,
  readEditorCode,
  resetTestState,
  selectProblem,
  setEditorCode,
} from "../support/app";

function wav(secondMs = 0) {
  const b = Buffer.alloc(44 + 32000 * 4 + secondMs * 32);
  b.write("RIFF");
  b.writeUInt32LE(b.length - 8, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(16000, 24);
  b.writeUInt32LE(32000, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(b.length - 44, 40);
  for (let i = 0; i < 24000; i++)
    b.writeInt16LE(Math.round(8000 * Math.sin((i * Math.PI) / 20)), 44 + i * 2);
  if (secondMs) b.copy(b, 44 + secondMs * 32, 44, 44 + 16000);
  return b;
}
function record(data: string, fixture: Buffer) {
  const report = JSON.parse(data.slice(data.indexOf(",") + 1));
  expect(report.mode).toBe("offline");
  expect(report.metrics.answerMs).toEqual([]);
  expect(report.metrics.usd).toBeNull();
  console.log(
    "VOICE_STUB",
    JSON.stringify({
      id: randomUUID(),
      scenario: report.scenario,
      hash: createHash("sha256").update(fixture).digest("hex"),
      marks: report.marks,
      metrics: report.metrics,
    }),
  );
  return report.marks as { ms: number; kind: string }[];
}
test.beforeEach(async ({ page, request }) => {
  await resetTestState(request);
  await createRoom(page, { displayName: "Alice" });
  await goToProblems(page);
  await selectProblem(page, "two-sum");
  await expect.poll(() => readEditorCode(page), { timeout: 15000 }).toContain("def twoSum");
  // Keep the solo room connected while navigating to the lab query in the SPA.
  await page.evaluate(() => {
    history.pushState(history.state, "", "?voiceLab=1");
    window.dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
  });
  await expect(page).toHaveURL(/solve\?voiceLab=1$/);
  const lab = page.getByRole("region", { name: "Voice comparison" });
  await lab.getByLabel("Voice architecture").selectOption("gpt-live");
  await expect(lab).toContainText("Offline");
});
test("GPT-Live offline WebRTC correction, interruption and retry", async ({ page }) => {
  const lab = page.getByRole("region", { name: "Voice comparison" });
  await lab
    .getByLabel("Replay WAV")
    .setInputFiles({ name: "tone.wav", mimeType: "audio/wav", buffer: wav() });
  const click = (name: string) => lab.getByRole("button", { name, exact: true }).click();
  await click("Start voice trial");
  await expect(lab).toContainText("Sounds 1", { timeout: 15000 });
  await expect(lab).toContainText("map");
  await click("Interrupt");
  await click("Mute");
  await expect(lab).toContainText("Muted");
  await click("Unmute");
  await setEditorCode(
    page,
    "class Solution:\n    def twoSum(self, nums, target):\n        # codeshare-stub:pass-all\n        return [0, 1]\n",
  );
  await page.getByTestId("run-code-button").click();
  await expect(lab).toContainText("latest run", { timeout: 10000 });
  await click("Stop");
  const data = decodeURIComponent(
    (await lab.getByText("Export timings").getAttribute("href")) ?? "",
  );
  for (const kind of [
    "speechStart",
    "speechEnd",
    "analysisStart",
    "discarded",
    "sound",
    "silenced",
    "edit",
    "run",
  ])
    expect(data).toContain(`"kind":"${kind}"`);
  expect(data).not.toContain('"kind":"answer"');
  expect(data).not.toMatch(/twoSum|latest run|map|sort|fault/);
  record(data, wav());
  await click("Start voice trial");
  await expect(lab).toContainText("Listening");
  await click("Stop");
});

for (const [scenario, secondMs] of [
  ["acknowledge", 3100],
  ["interrupt", 3100],
  ["pause", 4500],
  ["identifier", 0],
  ["clarify", 0],
  ["edit", 0],
  ["quiet", 62000],
] as const) {
  test(`offline duplex ${scenario}`, async ({ page }) => {
    test.setTimeout(110000);
    const lab = page.getByRole("region", { name: "Voice comparison" });
    const fixture = wav(secondMs);
    await lab.getByLabel("Scenario").selectOption(scenario);
    await lab
      .getByLabel("Replay WAV")
      .setInputFiles({ name: "tone.wav", mimeType: "audio/wav", buffer: fixture });
    await lab.getByText("Start voice trial").click();
    await expect(lab).toContainText("Listening", { timeout: 20000 });
    if (scenario === "edit" || scenario === "quiet") {
      await expect(lab).toContainText(scenario === "edit" ? "sort" : "quiet for a minute");
      const code = "class Solution:\n    def twoSum(self, nums, target):\n        pass\n";
      await setEditorCode(page, `${code}# first edit\n`);
      await setEditorCode(page, `${code}# second edit\n`);
      if (scenario === "edit") {
        await page.getByTestId("run-code-button").click();
        await expect(lab).toContainText("latest run", { timeout: 15000 });
      }
    }
    await expect(lab).toContainText(scenario === "interrupt" ? "Sounds 2" : "Sounds 1", {
      timeout: secondMs + 15000,
    });
    if (scenario === "identifier")
      await expect(lab).toContainText("seen_ids affect your O(n log n)");
    if (scenario === "clarify") await expect(lab).toContainText("exactly one solution");
    if (scenario === "acknowledge") {
      await expect(lab).toContainText("I use a map mm-hmm");
      await expect(lab).toContainText("Output idle");
    }
    await lab.getByRole("button", { name: "Stop", exact: true }).click();
    const data = decodeURIComponent(
      (await lab.getByText("Export timings").getAttribute("href")) ?? "",
    );
    const marks = record(data, fixture);
    const times = (kind: string) => marks.filter((m) => m.kind === kind).map((m) => m.ms);
    expect(times("fault")).toHaveLength(0);
    expect(times("sound")).toHaveLength(scenario === "interrupt" ? 2 : 1);
    if (secondMs) expect(times("speechStart")).toHaveLength(2);
    if (scenario === "pause" || scenario === "quiet")
      expect(times("sound")[0]).toBeGreaterThan(times("speechEnd")[1]);
    if (scenario === "acknowledge" || scenario === "interrupt") {
      expect(times("speechStart")[1]).toBeGreaterThan(times("sound")[0]);
      const delay = times("silenced")[0] - times("speechStart")[1];
      if (scenario === "acknowledge") expect(delay).toBeGreaterThan(800);
      else {
        expect(delay).toBeGreaterThanOrEqual(0);
        expect(delay).toBeLessThan(800);
      }
    }
  });
}
