/** Automatic tab activation, with horizontal arrow keys wrapping at either end. */
export function nextTabIndex(key: string, index: number, count: number): number | undefined {
  switch (key) {
    case "Home":
      return 0;
    case "End":
      return count - 1;
    case "ArrowLeft":
      return (index + count - 1) % count;
    case "ArrowRight":
      return (index + 1) % count;
    default:
      return undefined;
  }
}
