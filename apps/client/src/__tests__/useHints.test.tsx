import { SocketEvents } from "@codeshare/shared";
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useHints } from "../hooks/useHints.ts";

const mockEmit = vi.hoisted(() => vi.fn());

vi.mock("../hooks/useSocket.ts", () => ({
  useSocket: () => ({ socket: { emit: mockEmit }, connected: true }),
}));

afterEach(() => {
  mockEmit.mockReset();
});

describe("useHints", () => {
  it("sends the request id with an approval", () => {
    const { result } = renderHook(() => useHints());

    result.current.approveHint("request-1");

    expect(mockEmit).toHaveBeenCalledWith(SocketEvents.HINT_APPROVE, { requestId: "request-1" });
  });

  it("sends the request id with a deny", () => {
    const { result } = renderHook(() => useHints());

    result.current.denyHint("request-1");

    expect(mockEmit).toHaveBeenCalledWith(SocketEvents.HINT_DENY, { requestId: "request-1" });
  });
});
