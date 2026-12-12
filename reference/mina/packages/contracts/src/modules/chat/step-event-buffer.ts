import type { ChatRunStepEvent } from './chat.schemas'

/** The legacy sequence range also identifies the attempt in persisted steps. */
export const chatStepAttempt = (event: Pick<ChatRunStepEvent, 'attempt' | 'sequence'>): number =>
  event.attempt ?? Math.floor((event.sequence - 1) / 1_000_000) + 1

/** Bounded preview coalescing shared by the sender and browser. No replay queue.
 * Keep the first lifecycle record to preserve a step's start time/order; retain
 * only its latest preview/terminal update. Flush records in their arrival order. */
export class ChatStepEventBuffer {
  readonly #pending = new Map<string, { first?: { order: number; event: ChatRunStepEvent }; latest: { order: number; event: ChatRunStepEvent } }>()
  #order = 0
  #timer: ReturnType<typeof setTimeout> | undefined
  #closed = false

  constructor(private readonly publish: (events: ChatRunStepEvent[]) => void,
    private readonly options: { intervalMs?: number; maxKeys?: number; immediateLifecycle?: boolean } = {}) {}

  get pendingCount(): number { return this.#pending.size }

  push(event: ChatRunStepEvent): void {
    if (this.#closed) return
    if (this.options.immediateLifecycle && event.status !== 'delta') {
      this.flush()
      this.publish([event])
      return
    }
    const key = JSON.stringify([event.threadId, event.messageId, event.runId, chatStepAttempt(event), event.stepId])
    if (!this.#pending.has(key) && this.#pending.size >= (this.options.maxKeys ?? 64)) this.flush()
    const previous = this.#pending.get(key)
    if (previous && previous.latest.event.sequence >= event.sequence) return
    const latest = { event, order: ++this.#order }
    this.#pending.set(key, { latest,
      ...(previous?.first ? { first: previous.first }
        : previous?.latest.event.status === 'start' ? { first: previous.latest } : {}) })
    this.#timer ??= setTimeout(() => this.flush(), this.options.intervalMs ?? 50)
  }

  flush(): void {
    clearTimeout(this.#timer); this.#timer = undefined
    if (this.#closed || !this.#pending.size) return
    const records = [...this.#pending.values()].flatMap(entry => entry.first ? [entry.first, entry.latest] : [entry.latest])
    this.#pending.clear()
    records.sort((a, b) => a.order - b.order)
    this.publish(records.map(record => record.event))
  }

  close(): void { this.#closed = true; clearTimeout(this.#timer); this.#timer = undefined; this.#pending.clear() }
}
