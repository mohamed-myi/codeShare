import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { Doc } from "yjs";
import type { VoiceDriver, VoiceInput } from "../driver.ts";
import { scenarios, summarize } from "../trials.ts";
import { VoiceLab } from "../VoiceLab.tsx";

function setup(needsMic = false) {
  const doc = new Doc();
  const stop = vi.fn();
  let input: VoiceInput;
  const driver: VoiceDriver = {
    id: "mock",
    label: "Test",
    needsMic,
    open: vi.fn(async (i) => {
      input = i;
    }),
    update: vi.fn(),
    mute: vi.fn(),
    interrupt: vi.fn(),
    close: vi.fn(),
  };
  const track = { enabled: true, stop, addEventListener: vi.fn(), removeEventListener: vi.fn() };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  const getUserMedia = vi.fn(async () => stream);
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
  const props = {
    doc,
    drivers: [() => driver],
    problem: { title: "Pairs", description: "Find pairs", solution: "secret" },
    result: null,
    running: false,
  };
  const view = render(<VoiceLab {...props} />);
  return {
    doc,
    driver,
    view,
    track,
    props,
    getUserMedia,
    stream,
    emit: (event: unknown) => act(() => input.emit(event)),
  };
}
const start = () => fireEvent.click(screen.getByRole("button", { name: "Start voice trial" }));
it("tracks edits, corrections and safe run aggregates, dropping prior runs after edits", async () => {
  const { driver, doc, props, view, emit, getUserMedia } = setup();
  start();
  await screen.findByText("Listening");
  expect(getUserMedia).not.toHaveBeenCalled();
  act(() => {
    doc.getText("monaco").insert(0, "a");
  });
  emit({ kind: "caption", speaker: "candidate", text: "Actually use a map" });
  await waitFor(() =>
    expect(driver.update).toHaveBeenCalledWith({
      title: "Pairs",
      description: "Find pairs",
      revision: 1,
      explanation: 1,
      code: "a",
      run: null,
    }),
  );
  view.rerender(<VoiceLab {...props} running />);
  view.rerender(
    <VoiceLab
      {...props}
      result={{ type: "run", passed: 1, total: 2, cases: [], userStdout: "secret" }}
    />,
  );
  await waitFor(() =>
    expect(driver.update).toHaveBeenCalledWith(
      expect.objectContaining({ run: { passed: 1, total: 2 } }),
    ),
  );
  act(() => {
    doc.getText("monaco").insert(1, "b");
  });
  await waitFor(() =>
    expect(driver.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ run: null, revision: 2 }),
    ),
  );
  view.unmount();
  expect(driver.close).toHaveBeenCalledTimes(1);
});
it("requests the mic only on start, mutes tracks, and stops a session on invalid output", async () => {
  const { getUserMedia, driver, track, emit } = setup(true);
  expect(getUserMedia).not.toHaveBeenCalled();
  start();
  await screen.findByText("Listening");
  fireEvent.click(screen.getByRole("button", { name: "Mute" }));
  expect(track.enabled).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Interrupt" }));
  expect(driver.interrupt).toHaveBeenCalled();
  emit({ kind: "bad" });
  expect(track.stop).toHaveBeenCalled();
  emit({ kind: "caption", speaker: "agent", text: "obsolete" });
  expect(screen.queryByText("obsolete")).toBeNull();
  expect(screen.getByRole("alert")).toBeVisible();
});
it("releases a late microphone grant after Stop", async () => {
  const { driver, track } = setup(true);
  start();
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  await waitFor(() => expect(track.stop).toHaveBeenCalled());
  expect(driver.open).not.toHaveBeenCalled();
});
it("keeps acknowledgments separate from answers and excludes missing samples", () => {
  expect(new Set(scenarios.map((s) => s.id)).size).toBe(8);
  expect(
    summarize([
      { kind: "speechEnd", ms: 1 },
      { kind: "sound", ms: 10 },
      { kind: "answer", ms: 30 },
      { kind: "speechEnd", ms: 40 },
    ]),
  ).toMatchObject({ soundMs: [9], answerMs: [29], unanswered: 1 });
});
it("drops run results when code changed in flight and never forwards submission data", async () => {
  const { driver, doc, props, view } = setup();
  start();
  await screen.findByText("Listening");
  view.rerender(<VoiceLab {...props} running />);
  act(() => {
    doc.getText("monaco").insert(0, "new");
  });
  view.rerender(
    <VoiceLab
      {...props}
      result={{ type: "run", passed: 0, total: 1, cases: [], userStdout: "secret" }}
    />,
  );
  view.rerender(<VoiceLab {...props} running />);
  view.rerender(
    <VoiceLab {...props} result={{ type: "submit", passed: 1, total: 1, firstFailure: null }} />,
  );
  expect(driver.update).toHaveBeenLastCalledWith(
    expect.objectContaining({ run: null, code: "new" }),
  );
});
it("rejects unsupported replay files before acquiring the mic", async () => {
  const { getUserMedia } = setup(true);
  fireEvent.change(screen.getByLabelText("Replay WAV"), {
    target: { files: [new File(["fail"], "bad.exe")] },
  });
  expect(screen.getByRole("alert")).toHaveTextContent("WAV");
  expect(getUserMedia).not.toHaveBeenCalled();
});
it("replays the same WAV into the driver and releases its audio context without using the mic", async () => {
  const { getUserMedia, driver, stream } = setup(true);
  const play = vi.fn(),
    close = vi.fn(async () => {});
  vi.stubGlobal(
    "AudioContext",
    class {
      resume = async () => {};
      close = close;
      decodeAudioData = async () => ({ duration: 2 });
      createMediaStreamDestination = () => ({ stream });
      createBufferSource = () => ({ connect: vi.fn(), start: play });
    },
  );
  try {
    const file = Object.assign(new File(["RIFF0000WAVE"], "trial.wav"), {
      arrayBuffer: async () => new TextEncoder().encode("RIFF0000WAVE").buffer,
    });
    fireEvent.change(screen.getByLabelText("Replay WAV"), { target: { files: [file] } });
    start();
    await screen.findByText("Listening");
    expect(driver.open).toHaveBeenCalledWith(expect.objectContaining({ stream }));
    expect(play).toHaveBeenCalledOnce();
    expect(getUserMedia).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Stop"));
    expect(close).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});
it("fails closed on rejected mic access", async () => {
  const { getUserMedia, driver } = setup(true);
  getUserMedia.mockRejectedValueOnce(new Error("denied"));
  start();
  await screen.findByRole("alert");
  expect(driver.open).not.toHaveBeenCalled();
});
