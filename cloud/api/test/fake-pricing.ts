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
  version = 1n
  readonly rules = new Map<string, PricingRule>()

  constructor(private readonly now: Date) {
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

  async quote(model: Model, tier: string, limits: Usage): Promise<Quote> {
    return this.snapshot(model, tier, limits)
  }

  snapshot(model: Model, tier: string, limits: Usage): Quote {
    if (model.priceVersion !== undefined && model.priceVersion !== this.version) throw new Error('Stale price')
    const entries = Object.entries(metrics).find(([kind]) => kind === model.taskKind)?.[1]
    if (!entries) throw new Error('Unknown task')
    const now = this.now.getTime()
    let expiry = now + 60_000
    const rules = entries.map(metric => {
      const matches = [...this.rules.values()].filter(rule =>
        rule.metric === metric && rule.tier === tier && rule.task_kind === model.taskKind &&
        rule.provider === model.provider && Date.parse(rule.starts_at) <= now &&
        (!rule.ends_at || now < Date.parse(rule.ends_at)))
      const exact = matches.filter(rule => rule.model === model.model)
      const candidates = exact.length ? exact : matches.filter(rule => rule.model === 'default')
      const [rule] = candidates
      if (candidates.length !== 1 || !rule) throw new Error('Missing or ambiguous rule')
      if (rule.ends_at) expiry = Math.min(expiry, Date.parse(rule.ends_at))
      return rule
    })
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
    return { rules: structuredClone(rules), priceVersion: this.version, expiresAt: new Date(expiry), ...measure(rules, upper) }
  }
}
