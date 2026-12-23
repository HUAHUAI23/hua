type Member = { channelId: string; weight: bigint }

/**
 * Smooth weighted round robin, ported from mina. Weights 3:1:1 give a, b, a, c, a.
 * State is per process: each instance alone keeps the proportions, so their sum does too.
 */
export class WeightedRotation {
  // Map order doubles as recency. The least recently used cycle is evicted first.
  readonly #cycles = new Map<string, Map<string, bigint>>()
  readonly #maxCycles: number

  constructor(maxCycles = 4096) {
    this.#maxCycles = maxCycles
  }

  /** The weighted pick first, other weighted channels by weight, then the zero-weight standby channels. */
  order<T extends Member>(model: string, channels: readonly T[]): T[] {
    const weighted = channels.filter(channel => channel.weight > 0n)
    const first = this.#pick(model, weighted)
    const rest = weighted.filter(channel => channel !== first)
      .sort((a, b) => a.weight === b.weight ? 0 : a.weight > b.weight ? -1 : 1)
    return [...first ? [first] : [], ...rest, ...channels.filter(channel => channel.weight === 0n)]
  }

  #pick<T extends Member>(model: string, members: readonly T[]) {
    if (members.length <= 1) return members[0]
    const cycle = this.#cycle(JSON.stringify([model, ...members.map(m => [m.channelId, String(m.weight)])]))
    let total = 0n
    let best: { member: T; credit: bigint } | undefined
    for (const member of members) {
      const credit = (cycle.get(member.channelId) ?? 0n) + member.weight
      cycle.set(member.channelId, credit)
      total += member.weight
      if (!best || credit > best.credit) best = { member, credit }
    }
    if (best) cycle.set(best.member.channelId, best.credit - total)
    return best?.member
  }

  // Keyed by membership and weights, so requests that narrow the pool differently do not reset each other.
  #cycle(key: string) {
    const cycle = this.#cycles.get(key) ?? new Map<string, bigint>()
    this.#cycles.delete(key)
    this.#cycles.set(key, cycle)
    if (this.#cycles.size > this.#maxCycles) {
      const [oldest] = this.#cycles.keys()
      if (oldest !== undefined) this.#cycles.delete(oldest)
    }
    return cycle
  }
}
