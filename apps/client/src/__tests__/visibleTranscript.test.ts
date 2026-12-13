import type { InterviewerMessage } from "@codeshare/shared";
import { describe, expect, it } from "vitest";
import { selectVisibleTranscript } from "../reducers/roomReducer.ts";

function message(id: string, problemId: string): InterviewerMessage {
  return {
    id,
    role: "interviewer",
    text: `Message ${id}`,
    timestamp: "2026-12-01T10:00:00.000Z",
    authorName: "AI interviewer",
    problemId,
  };
}

describe("selectVisibleTranscript", () => {
  it("shows every message while no problem is loaded", () => {
    const transcript = [message("a", "p1"), message("b", "p2")];
    expect(selectVisibleTranscript(transcript, null)).toEqual({
      messages: transcript,
      hiddenCount: 0,
    });
  });

  it("keeps only the current problem's messages, in order, and counts the rest", () => {
    const transcript = [message("a", "p1"), message("b", "p2"), message("c", "p1")];
    const visible = selectVisibleTranscript(transcript, "p1");
    expect(visible.messages.map((m) => m.id)).toEqual(["a", "c"]);
    expect(visible.hiddenCount).toBe(1);
  });

  it("hides everything when no message belongs to the current problem", () => {
    const visible = selectVisibleTranscript([message("a", "p1")], "p3");
    expect(visible).toEqual({ messages: [], hiddenCount: 1 });
  });

  it("returns an empty result for an empty transcript", () => {
    expect(selectVisibleTranscript([], "p1")).toEqual({ messages: [], hiddenCount: 0 });
  });
});
