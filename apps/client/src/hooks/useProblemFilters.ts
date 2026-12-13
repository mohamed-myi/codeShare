import { CLIENT_LOG_EVENTS } from "@codeshare/shared";
import { useCallback, useEffect, useState } from "react";
import { z } from "zod";
import { getBrowserLogger } from "../lib/logger.ts";

export type DifficultyFilter = "" | "easy" | "medium" | "hard";

export interface ProblemFilters {
  query: string;
  category: string;
  difficulty: DifficultyFilter;
}

const problemFiltersSchema = z.object({
  query: z.string(),
  category: z.string(),
  difficulty: z.enum(["", "easy", "medium", "hard"]),
});

const EMPTY_FILTERS: ProblemFilters = { query: "", category: "", difficulty: "" };

export const PROBLEM_FILTERS_KEY_PREFIX = "codeshare:problem-filters:";

function storageKey(roomCode: string): string {
  return `${PROBLEM_FILTERS_KEY_PREFIX}${roomCode}`;
}

export function isDifficultyFilter(value: string): value is DifficultyFilter {
  return problemFiltersSchema.shape.difficulty.safeParse(value).success;
}

/** Reads the stored filters for a room. Anything that isn't valid gives empty filters. */
function readFilters(roomCode: string): ProblemFilters {
  const key = storageKey(roomCode);
  try {
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return EMPTY_FILTERS;
    const parsed = problemFiltersSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : EMPTY_FILTERS;
  } catch (error) {
    // A JSON parse error is bad stored data, not a storage failure, but both fall back the same way.
    if (!(error instanceof SyntaxError)) {
      void getBrowserLogger(window.location.pathname).warn({
        event: CLIENT_LOG_EVENTS.CLIENT_STORAGE_READ_FAILED,
        error: error instanceof Error ? error : new Error("Failed to read session storage."),
        context: { storage_key: key },
      });
    }
    return EMPTY_FILTERS;
  }
}

function writeFilters(roomCode: string, filters: ProblemFilters): void {
  const key = storageKey(roomCode);
  try {
    window.sessionStorage.setItem(key, JSON.stringify(filters));
  } catch (error) {
    void getBrowserLogger(window.location.pathname).warn({
      event: CLIENT_LOG_EVENTS.CLIENT_STORAGE_WRITE_FAILED,
      error: error instanceof Error ? error : new Error("Failed to write session storage."),
      context: { storage_key: key },
    });
  }
}

/**
 * The Problems page's search text and filters, kept per room code in sessionStorage, so
 * they last for the browser tab's session and survive a trip to the Solver and a reload
 * (AC-L12).
 */
export function useProblemFilters(roomCode: string) {
  const [stored, setStored] = useState(() => ({ roomCode, filters: readFilters(roomCode) }));

  // A different room reads its own filters on the same render.
  let current = stored;
  if (stored.roomCode !== roomCode) {
    current = { roomCode, filters: readFilters(roomCode) };
    setStored(current);
  }
  const filters = current.filters;

  useEffect(() => {
    writeFilters(stored.roomCode, stored.filters);
  }, [stored]);

  const update = useCallback((patch: Partial<ProblemFilters>) => {
    setStored((prev) => ({ roomCode: prev.roomCode, filters: { ...prev.filters, ...patch } }));
  }, []);

  const setQuery = useCallback((query: string) => update({ query }), [update]);
  const setCategory = useCallback((category: string) => update({ category }), [update]);
  const setDifficulty = useCallback(
    (difficulty: DifficultyFilter) => update({ difficulty }),
    [update],
  );
  const clear = useCallback(() => update(EMPTY_FILTERS), [update]);

  return { filters, setQuery, setCategory, setDifficulty, clear };
}
