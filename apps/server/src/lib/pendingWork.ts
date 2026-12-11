/** Work that nobody awaits, such as disconnect cleanup, so shutdown can wait for it. */
export class PendingWork {
  private readonly running = new Set<Promise<void>>();

  /** Tracks the work. The owner still handles its result and its errors. */
  track(work: Promise<unknown>): void {
    const settled = work.then(
      () => undefined,
      () => undefined,
    );
    this.running.add(settled);
    void settled.then(() => this.running.delete(settled));
  }

  /** Resolves once the work tracked so far has settled. Never rejects. */
  async drain(): Promise<void> {
    await Promise.all([...this.running]);
  }
}
