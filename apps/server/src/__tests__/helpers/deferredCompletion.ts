import { vi } from "vitest";

/** LLM completion stub whose calls stay pending until the test resolves them. */
export function createDeferredCompletion() {
  const pending: Array<(value: string) => void> = [];
  const complete = vi.fn(
    () =>
      new Promise<string>((resolve) => {
        pending.push(resolve);
      }),
  );
  const resolveAll = (value: string): void => {
    for (const resolve of pending.splice(0)) {
      resolve(value);
    }
  };
  return { complete, resolveAll };
}
