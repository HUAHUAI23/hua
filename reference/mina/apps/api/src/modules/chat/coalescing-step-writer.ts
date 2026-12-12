/** One active write and one latest snapshot per key, independent of token rate. */
export class CoalescingStepWriter<T> {
  private readonly pending = new Map<string, { value: T; dueAt: number }>()
  private active: Promise<void> | undefined
  private flushing: Promise<void> | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private failure: Error | undefined
  private closed = false
  private force = false
  private readonly abort = () => this.close()

  constructor(private readonly write: (value: T) => Promise<unknown>, private readonly options: {
    intervalMs: number
    maxKeys: number
    signal: AbortSignal
  }) {
    if (!Number.isFinite(options.intervalMs) || options.intervalMs <= 0 || !Number.isSafeInteger(options.maxKeys) || options.maxKeys < 1) {
      throw new Error('Invalid step writer limits.')
    }
    if (options.signal.aborted) this.closed = true
    else options.signal.addEventListener('abort', this.abort, { once: true })
  }

  get pendingCount() { return this.pending.size }

  enqueue(key: string, value: T, immediate: boolean): void {
    if (this.closed) return
    // Report persistence failure at flush, after the caller can save the paid
    // model result. Throwing from a preview callback would interrupt generation.
    if (this.failure) return
    const previous = this.pending.get(key)
    if (!previous && this.pending.size >= this.options.maxKeys) throw new Error('Too many pending progress steps.')
    this.pending.set(key, { value, dueAt: immediate ? 0 : previous?.dueAt ?? Date.now() + this.options.intervalMs })
    this.pump()
  }

  flush(): Promise<void> {
    if (this.flushing) return this.flushing
    this.force = true
    this.clearTimer()
    this.flushing = (async () => {
      do {
        this.pump()
        await this.active
      } while (!this.closed && !this.failure && (this.active || this.pending.size))
      if (this.failure) throw this.failure
    })().finally(() => { this.force = false; this.flushing = undefined })
    return this.flushing
  }

  close(): void {
    this.closed = true
    this.pending.clear()
    this.clearTimer()
    this.options.signal.removeEventListener('abort', this.abort)
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
  }

  private pump(): void {
    if (this.closed || this.failure || this.active) return
    this.clearTimer()
    const now = Date.now()
    let nextAt = Number.POSITIVE_INFINITY
    for (const [key, entry] of this.pending) {
      if (!this.force && entry.dueAt > now) { nextAt = Math.min(nextAt, entry.dueAt); continue }
      this.pending.delete(key)
      this.active = Promise.resolve().then(() => {
        if (!this.closed) return this.write(entry.value)
      }).then(() => {}).catch(error => {
        this.failure = error instanceof Error ? error : new Error(String(error))
        this.pending.clear()
      }).finally(() => { this.active = undefined; this.pump() })
      return
    }
    if (Number.isFinite(nextAt)) {
      this.timer = setTimeout(() => { this.timer = undefined; this.pump() }, Math.max(1, nextAt - now))
      this.timer.unref()
    }
  }
}
