import type { Metric, PricingRule } from '../contracts/billing.ts'
import type { Model, Quote, Usage } from '../contracts/ledger.ts'

export class PricingError extends Error {
  constructor(readonly code: 'HUA_PRICING_CHANGED' | 'HUA_PRICING_MISSING' | 'HUA_API_BAD_REQUEST', message: string) {
    super(message)
  }
}

export function checked(value: bigint) {
  if (typeof value !== 'bigint' || value < 0n || value > 9223372036854775807n) throw new PricingError('HUA_API_BAD_REQUEST', 'Invalid quantity')
  return value
}

/** Round the exact total once, then allocate whole credits by largest remainder. */
export function measure(rules: PricingRule[], usage: Usage) {
  if (Object.keys(usage).length !== rules.length) throw new PricingError('HUA_API_BAD_REQUEST', 'Incomplete usage')
  const denominator = rules.reduce((product, rule) => product * BigInt(rule.unit), 1n)
  let numerator = 0n
  const lines = rules.map(({ metric, unit, unit_price }) => {
    const value = usage[metric]
    if (value === undefined) throw new PricingError('HUA_API_BAD_REQUEST', 'Incomplete usage')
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

export const metrics: Record<string, Metric[]> = {
  llm: ['input_tokens', 'cached_tokens', 'output_tokens'],
  image: ['images'], video: ['milliseconds'], call: ['calls'],
}

export function supportsMetric(task: string, metric: Metric) {
  return Object.entries(metrics).some(([kind, entries]) => kind === task && entries.includes(metric))
}

/** Final usage includes cache hits in input_tokens. Only the saved quote supplies rates. */
export function charge(rules: PricingRule[], usage: Usage) {
  const actual = { ...usage }
  if (actual.input_tokens !== undefined && actual.cached_tokens !== undefined) {
    actual.input_tokens -= checked(actual.cached_tokens)
  }
  return measure(rules, actual)
}

/** A model with any price per specification needs one for the requested specification. */
function matchesSpec(rule: PricingRule, model: Model) {
  return Object.entries(rule.spec ?? {}).every(([param, value]) =>
    model.spec !== undefined && Object.hasOwn(model.spec, param) && model.spec[param] === value)
}

/**
 * Match all metrics at one instant. A scheduled change can shorten the quote's lifetime.
 * An exact model outranks `default`, then rules with a spec outrank rules without one.
 * Only the highest rank present is considered, so an unpriced specification never takes another price.
 */
export function quoteAt(
  available: PricingRule[], model: Model, tier: string, limits: Usage,
  now: number, configuredAt: number, versionAt: (time: number, rule: PricingRule) => bigint,
): Quote {
  const entries = Object.entries(metrics).find(([kind]) => kind === model.taskKind)?.[1]
  if (!entries) throw new PricingError('HUA_API_BAD_REQUEST', 'Unknown task')
  let effectiveAt = configuredAt
  let expiry = now + 60_000
  const rank = (rule: PricingRule) => (rule.model === model.model ? 2 : 0) + (rule.spec ? 1 : 0)
  const rules = entries.map(metric => {
    const relevant = available.filter(rule =>
      rule.metric === metric && rule.tier === tier && rule.task_kind === model.taskKind &&
      rule.provider === model.provider && (rule.model === model.model || rule.model === 'default'))
    const matches = relevant.filter(rule =>
      Date.parse(rule.starts_at) <= now && (!rule.ends_at || now < Date.parse(rule.ends_at)))
    const highest = Math.max(...matches.map(rank))
    const candidates = matches.filter(rule => rank(rule) === highest && matchesSpec(rule, model))
    const [rule] = candidates
    if (candidates.length !== 1 || !rule) throw new PricingError('HUA_PRICING_MISSING', 'Missing or ambiguous rule')
    effectiveAt = Math.max(effectiveAt, Date.parse(rule.starts_at))
    if (rule.ends_at) expiry = Math.min(expiry, Date.parse(rule.ends_at))
    // A rule can resume after a higher-ranked window and be superseded by the next one.
    for (const other of relevant) {
      if (rank(other) <= rank(rule)) continue
      const start = Date.parse(other.starts_at)
      if (start > now) expiry = Math.min(expiry, start)
      else if (other.ends_at) effectiveAt = Math.max(effectiveAt, Date.parse(other.ends_at))
    }
    return rule
  })
  const [first] = rules
  if (!first) throw new Error('Task without metrics')
  const priceVersion = versionAt(effectiveAt, first)
  if (model.priceVersion !== undefined && model.priceVersion !== priceVersion) throw new PricingError('HUA_PRICING_CHANGED', 'Stale price')
  const upper = { ...limits }
  if (model.taskKind === 'llm') {
    const [input, cache] = rules
    if (!input || !cache || upper.input_tokens === undefined || upper.cached_tokens !== undefined) {
      throw new PricingError('HUA_API_BAD_REQUEST', 'Invalid input limit')
    }
    checked(upper.input_tokens)
    const higher = BigInt(cache.unit_price) * BigInt(input.unit) > BigInt(input.unit_price) * BigInt(cache.unit)
    upper.cached_tokens = higher ? upper.input_tokens : 0n
    if (higher) upper.input_tokens = 0n
  }
  return { rules: structuredClone(rules), priceVersion, expiresAt: new Date(expiry), ...measure(rules, upper) }
}
