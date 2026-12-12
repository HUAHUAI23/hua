/** Tracks actual completion, including operations whose caller has timed out. */
export class PendingWork {
  readonly #pending = new Set<Promise<unknown>>()

  get size(): number { return this.#pending.size }

  track<T>(work: Promise<T>): Promise<T> {
    this.#pending.add(work)
    // Observe both outcomes without creating an unhandled rejecting finally promise.
    void work.then(() => this.#pending.delete(work), () => this.#pending.delete(work))
    return work
  }

  async settled(): Promise<void> {
    while (this.#pending.size) await Promise.allSettled([...this.#pending])
  }
}

/** A timeout stops waiting; it never pretends the underlying operation has stopped. */
export const waitUntil = async (work: Promise<unknown>, deadlineAt: number): Promise<boolean> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work.then(() => true),
      new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), Math.max(0, deadlineAt - Date.now())) }),
    ])
  } finally { clearTimeout(timer) }
}
