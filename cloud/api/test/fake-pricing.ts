import type { Metric, PricingRule } from '../src/contracts/billing.ts'
import type { Model, Pricing, Quote, Usage } from '../src/contracts/ledger.ts'

export function checked(value: bigint) {
  if (typeof value !== 'bigint' || value < 0n || value > 9223372036854775807n) throw new Error('Invalid quantity')
  return value
}

/** Round the exact total once, then allocate whole credits by largest remainder. */
export function measure(rules: PricingRule[], usage: Usage) {
  if (Object.keys(usage).length !== rules.length) throw new Error('Incomplete usage')
  const denominator = rules.reduce((product, rule) => product * BigInt(rule.unit), 1n)
  let numerator = 0n
  const lines = rules.map(({ metric, unit, unit_price }) => {
    const value = usage[metric]
    if (value === undefined) throw new Error('Incomplete usage')
    const quantity = checked(value)
    const cost = quantity * BigInt(unit_price) * (denominator / BigInt(unit))
    numerator += cost
    return { item: { metric, quantity, amount: cost / denominator }, remainder: cost % denominator }
  })
  const H = checked((numerator + denominator - 1n) / denominator)
  const items = lines.map(line => line.item)
  let remaining = H - items.reduce((sum, item) => sum + item.amount, 0n)
  for (const { item } of lines.sort((a, b) => {
    if (a.remainder === b.remainder) return 0
    return a.remainder > b.remainder ? -1 : 1
  })) {
    if (remaining === 0n) break
    item.amount++
    remaining--
  }
  return { items, H }
}

const metrics = {
  llm: ['input_tokens', 'cached_tokens', 'output_tokens'],
  image: ['images'], video: ['milliseconds'], call: ['calls'],
} satisfies Record<string, Metric[]>

export class FakePricing implements Pricing {
  private baseVersion = 1n
  private configuredAt: number
  readonly rules = new Map<string, PricingRule>()

  constructor(private readonly now: Date) {
    this.configuredAt = now.getTime()
    for (const [task_kind, entries] of Object.entries(metrics)) {
      for (const metric of entries) {
        this.rules.set(metric, {
          task_kind, metric, provider: 'fake', model: 'default', tier: 'free',
          unit: metric === 'milliseconds' ? '1000' : '1', unit_price: metric === 'input_tokens' ? '2' : '1',
          starts_at: '1970-01-01T00:00:00Z', ends_at: null,
        })
      }
    }
  }

  /** Each scheduled boundary after the last write has its own place in the version sequence. */
  private versionAt(time: number) {
    let version = this.baseVersion
    for (const rule of this.rules.values()) {
      for (const date of [rule.starts_at, rule.ends_at]) {
        if (!date) continue
        const at = Date.parse(date)
        if (this.configuredAt < at && at <= time) version++
      }
    }
    return version
  }

  setRule(id: string, rule: PricingRule) {
    const now = this.now.getTime()
    this.baseVersion = this.versionAt(now) + 1n
    this.configuredAt = now
    this.rules.set(id, rule)
  }

  async quote(model: Model, tier: string, limits: Usage): Promise<Quote> {
    return this.snapshot(model, tier, limits)
  }

  snapshot(model: Model, tier: string, limits: Usage): Quote {
    const entries = Object.entries(metrics).find(([kind]) => kind === model.taskKind)?.[1]
    if (!entries) throw new Error('Unknown task')
    const now = this.now.getTime()
    let effectiveAt = this.configuredAt
    let expiry = now + 60_000
    const rules = entries.map(metric => {
      const relevant = [...this.rules.values()].filter(rule =>
        rule.metric === metric && rule.tier === tier && rule.task_kind === model.taskKind &&
        rule.provider === model.provider && (rule.model === model.model || rule.model === 'default'))
      const matches = relevant.filter(rule =>
        Date.parse(rule.starts_at) <= now && (!rule.ends_at || now < Date.parse(rule.ends_at)))
      const exact = matches.filter(rule => rule.model === model.model)
      const candidates = exact.length ? exact : matches.filter(rule => rule.model === 'default')
      const [rule] = candidates
      if (candidates.length !== 1 || !rule) throw new Error('Missing or ambiguous rule')
      effectiveAt = Math.max(effectiveAt, Date.parse(rule.starts_at))
      if (rule.ends_at) expiry = Math.min(expiry, Date.parse(rule.ends_at))
      // A default can resume after an exact window and be superseded by the next one.
      if (rule.model !== model.model) {
        for (const other of relevant) {
          if (other.model !== model.model) continue
          const start = Date.parse(other.starts_at)
          if (start > now) expiry = Math.min(expiry, start)
          else if (other.ends_at) effectiveAt = Math.max(effectiveAt, Date.parse(other.ends_at))
        }
      }
      return rule
    })
    const priceVersion = this.versionAt(effectiveAt)
    if (model.priceVersion !== undefined && model.priceVersion !== priceVersion) throw new Error('Stale price')
    const upper = { ...limits }
    if (model.taskKind === 'llm') {
      const [input, cache] = rules
      if (!input || !cache || upper.input_tokens === undefined || upper.cached_tokens !== undefined) {
        throw new Error('Invalid input limit')
      }
      const higher = BigInt(cache.unit_price) * BigInt(input.unit) > BigInt(input.unit_price) * BigInt(cache.unit)
      upper.cached_tokens = higher ? upper.input_tokens : 0n
      if (higher) upper.input_tokens = 0n
    }
    return { rules: structuredClone(rules), priceVersion, expiresAt: new Date(expiry), ...measure(rules, upper) }
  }
}
