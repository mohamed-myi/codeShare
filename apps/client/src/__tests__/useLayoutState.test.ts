import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockLocalStorage } from "./utils/mock-localStorage.js";

const mockBrowserLogger = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("../lib/logger.ts", () => ({
  getBrowserLogger: () => mockBrowserLogger,
}));

import { useLayoutState } from "../hooks/useLayoutState.ts";

const STORAGE_KEY = "codeshare:layout";
let store: ReturnType<typeof createMockLocalStorage>["store"];
let mockStorage: ReturnType<typeof createMockLocalStorage>["mock"];

beforeEach(() => {
  ({ store, mock: mockStorage } = createMockLocalStorage());
  vi.stubGlobal("localStorage", mockStorage);
  Object.defineProperty(window, "localStorage", {
    value: mockStorage,
    writable: true,
    configurable: true,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  mockBrowserLogger.info.mockReset();
  mockBrowserLogger.warn.mockReset();
  mockBrowserLogger.error.mockReset();
  vi.restoreAllMocks();
});

describe("useLayoutState", () => {
  it("returns default state when localStorage is empty", () => {
    const { result } = renderHook(() => useLayoutState());

    expect(result.current.state).toEqual({
      activeResultsTab: "testcases",
    });
  });

  it("reads persisted state from localStorage", () => {
    store.set(
      STORAGE_KEY,
      JSON.stringify({
        problemCollapsed: true,
        resultsCollapsed: false,
        activeResultsTab: "results",
      }),
    );

    const { result } = renderHook(() => useLayoutState());

    // AC-XE2: a layout saved by an earlier release keeps its tab; the panels open anyway.
    expect(result.current.state).toEqual({ activeResultsTab: "results" });
  });

  it("does not restore the collapsed flags of an earlier layout", () => {
    store.set(
      STORAGE_KEY,
      JSON.stringify({
        problemCollapsed: true,
        resultsCollapsed: true,
        activeResultsTab: "interviewer",
      }),
    );

    const { result } = renderHook(() => useLayoutState());

    expect(result.current.state).toEqual({ activeResultsTab: "interviewer" });
  });

  it("setActiveResultsTab is a no-op for the tab already shown", () => {
    const { result } = renderHook(() => useLayoutState());

    const before = result.current.state;
    act(() => {
      result.current.setActiveResultsTab("testcases");
    });

    expect(result.current.state).toBe(before);
    expect(store.get(STORAGE_KEY)).toBeUndefined();
  });

  it("setActiveResultsTab updates tab", () => {
    const { result } = renderHook(() => useLayoutState());

    act(() => {
      result.current.setActiveResultsTab("results");
    });

    expect(result.current.state.activeResultsTab).toBe("results");
  });

  it("persists state changes to localStorage", () => {
    const { result } = renderHook(() => useLayoutState());

    act(() => {
      result.current.setActiveResultsTab("results");
    });

    const raw = store.get(STORAGE_KEY);
    expect(raw).toBeDefined();
    const parsed = JSON.parse(raw as string);
    expect(parsed).toEqual({ activeResultsTab: "results" });
  });

  it("handles corrupted localStorage gracefully", () => {
    store.set(STORAGE_KEY, "not-json{{{");

    const { result } = renderHook(() => useLayoutState());

    expect(result.current.state).toEqual({
      activeResultsTab: "testcases",
    });
  });

  it("handles localStorage with wrong shape gracefully", () => {
    store.set(STORAGE_KEY, JSON.stringify({ foo: "bar" }));

    const { result } = renderHook(() => useLayoutState());

    expect(result.current.state).toEqual({
      activeResultsTab: "testcases",
    });
  });

  it("logs localStorage read failures", () => {
    vi.spyOn(mockStorage, "getItem").mockImplementation(() => {
      throw new Error("storage unavailable");
    });

    renderHook(() => useLayoutState());

    expect(mockBrowserLogger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "client_storage_read_failed",
        error: expect.objectContaining({ message: "storage unavailable" }),
      }),
    );
  });

  it("logs localStorage write failures", () => {
    vi.spyOn(mockStorage, "setItem").mockImplementation(() => {
      throw new Error("quota exceeded");
    });

    const { result } = renderHook(() => useLayoutState());

    act(() => {
      result.current.setActiveResultsTab("results");
    });

    expect(mockBrowserLogger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "client_storage_write_failed",
        error: expect.objectContaining({ message: "quota exceeded" }),
      }),
    );
  });
});
