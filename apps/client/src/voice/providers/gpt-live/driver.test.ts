import { expect, it } from "vitest";
import create from "./driver.ts";
import { Energy } from "./energy.ts";

it("uses two voiced and ten quiet 20ms frames", () => {
  const edges: boolean[] = [];
  const detector = new Energy((active) => edges.push(active));
  for (const x of [0.014, 0.02, 0, 0.02, 0.02, ...Array(9).fill(0)]) detector.frame(x);
  expect(edges).toEqual([true]);
  detector.frame(0);
  expect(edges).toEqual([true, false]);
});
it("denies missing stream and supports abort and repeated cleanup", async () => {
  const driver = create();
  expect(driver.needsMic).toBe(true);
  const input = {
    stream: null,
    signal: new AbortController().signal,
    initial: {
      title: "Two Sum",
      description: "",
      code: "",
      run: null,
      explanation: 0,
      revision: 0,
    },
    policy: "",
    emit: () => {},
  };
  await expect(driver.open(input)).rejects.toThrow();
  driver.close();
  driver.close();
  await expect(create().open({ ...input, signal: AbortSignal.abort() })).rejects.toThrow();
});
