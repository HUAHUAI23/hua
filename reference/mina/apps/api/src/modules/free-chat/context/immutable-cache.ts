/**
 * Values that never change once written (preset revisions, output revisions, frozen lane
 * references), so an entry never goes stale and replicas need no coordination. The cache only
 * bounds memory, oldest use first.
 */
export class ImmutableCache<T> {
  readonly #entries = new Map<string, { value: T; bytes: number }>()
  #bytes = 0

  constructor(private readonly maxBytes: number, private readonly sizeOf: (value: T) => number) {}

  async get(key: string, load: () => Promise<T | undefined>): Promise<T | undefined> {
    const entry = this.#entries.get(key)
    if (entry) {
      this.#entries.delete(key)
      this.#entries.set(key, entry)
      return entry.value
    }
    const value = await load()
    if (value !== undefined) this.#set(key, value)
    return value
  }

  delete(key: string): void {
    const entry = this.#entries.get(key)
    if (!entry) return
    this.#entries.delete(key)
    this.#bytes -= entry.bytes
  }

  #set(key: string, value: T): void {
    const bytes = this.sizeOf(value)
    if (bytes > this.maxBytes) return
    this.#entries.set(key, { value, bytes })
    this.#bytes += bytes
    for (const [oldest, entry] of this.#entries) {
      if (this.#bytes <= this.maxBytes) break
      this.#entries.delete(oldest)
      this.#bytes -= entry.bytes
    }
  }
}

export const textBytes = (text: string): number => text.length * 2
