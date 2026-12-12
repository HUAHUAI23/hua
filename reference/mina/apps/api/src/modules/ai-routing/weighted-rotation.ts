/**
 * Smooth weighted round robin (nginx): weights 3:1:1 give a, b, a, c, a — the configured share
 * over every cycle, interleaved, rather than only on average. State is per replica. Each replica
 * alone produces the configured proportions, so their sum does too, with no coordination.
 */
export interface WeightedMember {
  readonly id: string
  readonly weight: number
}

interface RotationState {
  signature: string
  current: Map<string, number>
}

export class WeightedRotation {
  // Map order doubles as recency: a key is re-inserted on every pick, the oldest is evicted first.
  readonly #state = new Map<string, RotationState>()

  constructor(private readonly maxKeys = 4096) {}

  /** The member that takes the next request, among those with a positive weight. */
  pick(key: string, members: readonly WeightedMember[]): string | undefined {
    const eligible = members.filter(member => member.weight > 0)
    if (eligible.length <= 1) return eligible[0]?.id
    const current = this.#touch(key, eligible.map(member => `${member.id}=${member.weight}`).join('\n'))
    let total = 0, bestId = '', best = Number.NEGATIVE_INFINITY
    for (const member of eligible) {
      const value = (current.get(member.id) ?? 0) + member.weight
      current.set(member.id, value)
      total += member.weight
      if (value > best) { best = value; bestId = member.id }
    }
    current.set(bestId, best - total)
    return bestId
  }

  /**
   * A changed membership or weight starts a fresh cycle: credit earned under the old split would
   * otherwise skew the first requests of the new one.
   */
  #touch(key: string, signature: string): Map<string, number> {
    const existing = this.#state.get(key)
    const state = existing?.signature === signature ? existing : { signature, current: new Map<string, number>() }
    this.#state.delete(key)
    this.#state.set(key, state)
    if (this.#state.size > this.maxKeys) this.#state.delete(this.#state.keys().next().value!)
    return state.current
  }
}
