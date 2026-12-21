import { sql } from 'drizzle-orm'
import type { z } from 'zod'
import { billingSchemas, pricingRule, type PricingRule } from '../contracts/billing.ts'
import type { Model, Pricing, Usage } from '../contracts/ledger.ts'
import type { CloudDatabase } from '../db/client.ts'
import { PricingError, quoteAt } from './quote.ts'

type EstimateRequest = z.infer<typeof billingSchemas.EstimateRequest>
type Estimate = z.infer<typeof billingSchemas.Estimate>

function resolveProvider(rules: PricingRule[], model: string, now: number) {
  const active = rules.filter(rule =>
    Date.parse(rule.starts_at) <= now && (!rule.ends_at || now < Date.parse(rule.ends_at)))
  const exact = active.filter(rule => rule.model === model)
  const providers = new Set((exact.length ? exact : active).map(rule => rule.provider))
  const [provider] = providers
  if (!provider || providers.size !== 1) throw new PricingError('HUA_PRICING_MISSING', 'Missing or ambiguous provider')
  return provider
}

/** Accepts either the pool for estimates or the caller's transaction for admission. */
export class PostgresPricing implements Pricing {
  constructor(
    private readonly db: Pick<CloudDatabase, 'execute'>,
    private readonly clock: () => number = Date.now,
  ) {}

  quote(model: Model, tier: string, limits: Usage) {
    return this.read(model, tier, limits)
  }

  async estimate(request: EstimateRequest, tier: string): Promise<Estimate> {
    const limits: Usage = {}
    for (const { metric, quantity } of request.usage) {
      if (limits[metric] !== undefined) throw new PricingError('HUA_API_BAD_REQUEST', 'Duplicate metric')
      limits[metric] = BigInt(quantity)
    }
    const quote = await this.read({ model: request.model, taskKind: request.task_kind }, tier, limits)
    return {
      items: quote.items.map(({ metric, quantity, amount }) => ({ metric, quantity: String(quantity), amount: String(amount) })),
      total: String(quote.H), price_version: String(quote.priceVersion), expires_at: quote.expiresAt.toISOString(),
    }
  }

  private async read(target: Omit<Model, 'provider'> & { provider?: string }, tier: string, limits: Usage) {
    // Read the book revision and matching windows in the same statement snapshot.
    const rows = await this.db.execute<PricingRule & { revision: string }>(sql`
      SELECT (SELECT max(revision)::text FROM billing.pricing_rules) AS revision,
             model_key AS model, provider, task_kind, tier, metric, unit::text, unit_price::text,
             starts_at, ends_at
      FROM billing.pricing_rules
      WHERE NOT superseded AND model_key IN (${target.model}, 'default') AND task_kind = ${target.taskKind}
        AND tier = ${tier}
      ORDER BY billing.pricing_rules.revision`)
    const rules = rows.map(({ revision, starts_at, ends_at, ...rule }) => pricingRule.parse({
      ...rule, starts_at: new Date(starts_at).toISOString(), ends_at: ends_at && new Date(ends_at).toISOString(),
    }))
    const now = this.clock()
    const provider = target.provider ?? resolveProvider(rules, target.model, now)
    const revision = BigInt(rows[0]?.revision ?? '0')
    // Every window contributes at most two scheduled changes. Rank simultaneous
    // changes by provider so an estimate cannot authorize another channel's rate.
    const events = rules.flatMap(rule => [rule.starts_at, rule.ends_at]
      .filter((date): date is string => date !== null)
      .map(date => ({ at: Date.parse(date), provider: rule.provider })))
    const versionAt = (time: number) => revision + BigInt(events.filter(event =>
      event.at < time || (event.at === time && event.provider <= provider)).length)
    const quote = quoteAt(rules, { ...target, provider }, tier, limits, now, -Infinity, versionAt)
    if (!target.provider) {
      for (const event of events) {
        if (event.provider !== provider && event.at > now && event.at < quote.expiresAt.getTime()) {
          quote.expiresAt = new Date(event.at)
        }
      }
    }
    return quote
  }
}
