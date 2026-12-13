import { CLIENT_LOG_EVENTS } from "@codeshare/shared";
import { useCallback, useState } from "react";
import { getBrowserLogger } from "../lib/logger.ts";

type ResultsTab = "testcases" | "results" | "interviewer";

/**
 * Only the results tab is stored. The panels open after every reload (AC-XE2), so their
 * collapsed state lives in the Solver and follows the panel library.
 */
interface LayoutState {
  activeResultsTab: ResultsTab;
}

const STORAGE_KEY = "codeshare:layout";

const DEFAULT_STATE: LayoutState = {
  activeResultsTab: "testcases",
};

const RESULTS_TABS: readonly ResultsTab[] = ["testcases", "results", "interviewer"];

function isResultsTab(value: unknown): value is ResultsTab {
  return RESULTS_TABS.includes(value as ResultsTab);
}

/** Reads the stored tab. A layout saved by an earlier release also held 2 collapsed flags. */
function readFromStorage(): LayoutState {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_STATE;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null && "activeResultsTab" in parsed) {
      const tab = (parsed as { activeResultsTab: unknown }).activeResultsTab;
      if (isResultsTab(tab)) return { activeResultsTab: tab };
    }
    return DEFAULT_STATE;
  } catch (error) {
    void getBrowserLogger(window.location.pathname).warn({
      event: CLIENT_LOG_EVENTS.CLIENT_STORAGE_READ_FAILED,
      error: error instanceof Error ? error : new Error("Failed to read local storage."),
      context: {
        storage_key: STORAGE_KEY,
      },
    });
    return DEFAULT_STATE;
  }
}

function writeToStorage(state: LayoutState): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (error) {
    void getBrowserLogger(window.location.pathname).warn({
      event: CLIENT_LOG_EVENTS.CLIENT_STORAGE_WRITE_FAILED,
      error: error instanceof Error ? error : new Error("Failed to write local storage."),
      context: {
        storage_key: STORAGE_KEY,
      },
    });
  }
}

export function useLayoutState() {
  const [state, setState] = useState<LayoutState>(readFromStorage);

  const setActiveResultsTab = useCallback((tab: ResultsTab) => {
    setState((prev) => {
      if (prev.activeResultsTab === tab) return prev;
      const next = { ...prev, activeResultsTab: tab };
      writeToStorage(next);
      return next;
    });
  }, []);

  return {
    state,
    setActiveResultsTab,
  };
}
