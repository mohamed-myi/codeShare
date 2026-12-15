import type { ProblemListItem } from "@codeshare/shared";
import { useEffect, useState } from "react";
import { fetchProblems } from "../lib/api.ts";

export function useProblems() {
  const [attempt, setAttempt] = useState(0);
  const [problems, setProblems] = useState<ProblemListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  function reload() {
    setLoading(true);
    setAttempt((value) => value + 1);
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: retry issues a new request.
  useEffect(() => {
    let active = true;

    async function loadProblems() {
      try {
        const nextProblems = await fetchProblems();
        if (!active) {
          return;
        }
        setProblems(nextProblems);
        setError(null);
      } catch {
        if (!active) {
          return;
        }
        setProblems([]);
        setError("Couldn't load problems.");
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    }

    void loadProblems();

    return () => {
      active = false;
    };
  }, [attempt]);

  return { problems, loading, error, reload };
}
