import type { MarketContent } from '@mina/contracts/modules/market'

/**
 * Package prompts by content id. Content rows never change, so an entry never goes stale and
 * replicas need no coordination; the cache only bounds memory, oldest use first.
 */
export class MarketContentCache {
  readonly #entries = new Map<string, { content: MarketContent; bytes: number }>()
  #bytes = 0

  constructor(private readonly maxBytes = 64 * 1024 * 1024) {}

  get(id: string): MarketContent | undefined {
    const entry = this.#entries.get(id)
    if (!entry) return undefined
    // Re-insert to mark it most recently used.
    this.#entries.delete(id)
    this.#entries.set(id, entry)
    return entry.content
  }

  set(id: string, content: MarketContent, bytes: number): void {
    if (bytes > this.maxBytes) return
    const existing = this.#entries.get(id)
    if (existing) {
      this.#bytes -= existing.bytes
      this.#entries.delete(id)
    }
    this.#entries.set(id, { content, bytes })
    this.#bytes += bytes
    for (const [key, entry] of this.#entries) {
      if (this.#bytes <= this.maxBytes) break
      this.#entries.delete(key)
      this.#bytes -= entry.bytes
    }
  }
}
