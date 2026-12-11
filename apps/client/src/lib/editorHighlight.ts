// Tiny event bus decoupling the interviewer panel from the Monaco editor:
// the panel requests a line highlight; the mounted editor (if any) renders it.

type HighlightListener = (line: number) => void;

const listeners = new Set<HighlightListener>();

export function requestLineHighlight(line: number): void {
  for (const listener of listeners) {
    listener(line);
  }
}

export function subscribeLineHighlight(listener: HighlightListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
