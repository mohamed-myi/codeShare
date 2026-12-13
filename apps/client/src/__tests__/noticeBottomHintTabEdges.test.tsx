import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { NoticeStack } from "../components/NoticeStack.tsx";
import { initialRoomState, roomReducer } from "../reducers/roomReducer.ts";

describe("hintStreamStartCount (AC-D3, R-13)", () => {
  it("counts only the first chunk of a stream", () => {
    let state = roomReducer(initialRoomState, { type: "HINT_CHUNK", payload: { text: "a" } });
    state = roomReducer(state, { type: "HINT_CHUNK", payload: { text: "b" } });
    expect(state.hintStreamStartCount).toBe(1);
  });

  it("doesn't count a chunk of a stream already known from room state", () => {
    const streaming = { ...initialRoomState, isHintStreaming: true };
    const next = roomReducer(streaming, { type: "HINT_CHUNK", payload: { text: "a" } });
    expect(next.hintStreamStartCount).toBe(0);
  });

  it("counts a new stream after the last one finished", () => {
    let state = roomReducer(initialRoomState, { type: "HINT_CHUNK", payload: { text: "a" } });
    state = { ...state, isHintStreaming: false };
    state = roomReducer(state, { type: "HINT_CHUNK", payload: { text: "b" } });
    expect(state.hintStreamStartCount).toBe(2);
  });
});

describe("NoticeStack bottom offset (AC-D1)", () => {
  it("reads its bottom offset from --notice-bottom-offset with a 0px fallback", () => {
    render(
      <NoticeStack
        alertRef={() => {}}
        politeRef={() => {}}
        alerts={null}
        polite={null}
        hasAlerts={false}
      />,
    );
    expect(screen.getByTestId("notice-stack")).toHaveClass(
      "bottom-[calc(var(--notice-bottom-offset,0px)+1rem)]",
    );
  });
});
