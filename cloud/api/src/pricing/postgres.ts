import { sql } from 'drizzle-orm'
import type { z } from 'zod'
import { billingSchemas, pricingRule, type PriceSpec, type PricingRule } from '../contracts/billing.ts'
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
    const { model, task_kind: taskKind, spec } = request
    const quote = await this.read({ model, taskKind, ...(spec && { spec }) }, tier, limits)
    const priced = quote.rules[0]?.spec
    return {
      items: quote.items.map(({ metric, quantity, amount }) => ({ metric, quantity: String(quantity), amount: String(amount) })),
      total: String(quote.H), price_version: String(quote.priceVersion), expires_at: quote.expiresAt.toISOString(),
      ...(priced && { spec: priced }),
    }
  }

  private async read(target: Omit<Model, 'provider'> & { provider?: string }, tier: string, limits: Usage) {
    // Read the book revision and matching windows in the same statement snapshot.
    type Row = Omit<PricingRule, 'starts_at' | 'ends_at' | 'spec'> & {
      spec: PriceSpec | null
      starts_at: Date
      ends_at: Date | null
      revision: string
      slot: string
      width: string
    }
    const rows = await this.db.execute<Row>(sql`
      WITH candidates AS (
        SELECT model_key AS model, provider, task_kind, tier, metric, unit::text, unit_price::text,
               starts_at, ends_at, nullif(spec, '{}') AS spec, dense_rank() OVER (ORDER BY tier, provider, spec) AS slot
        FROM billing.pricing_rules
        WHERE NOT superseded AND model_key IN (${target.model}, 'default') AND task_kind = ${target.taskKind}
      )
      SELECT *, (SELECT max(revision)::text FROM billing.pricing_rules) AS revision,
             (SELECT max(slot)::text FROM candidates) AS width
      FROM candidates WHERE tier = ${tier}`)
    const rules = rows.map(({ revision, slot, width, starts_at, ends_at, spec, ...rule }) => pricingRule.parse({
      ...rule, ...(spec && { spec }), starts_at: new Date(starts_at).toISOString(), ends_at: ends_at && new Date(ends_at).toISOString(),
    }))
    const now = this.clock()
    const provider = target.provider ?? resolveProvider(rules, target.model, now)

    // A different channel can supersede a default, even while its own window stays open.
    // Reserve a distinct slot per tier/channel/spec for each successive price change.
    const edges = rules.flatMap(rule => rule.ends_at
      ? [Date.parse(rule.starts_at), Date.parse(rule.ends_at)] : [Date.parse(rule.starts_at)])
    const passed = edges.filter(at => at <= now).length
    const quote = quoteAt(rules, { ...target, provider }, tier, limits, now, -Infinity, (_, rule) => {
      const row = rows[rules.indexOf(rule)]
      if (!row) throw new Error('Quoted an unknown rule')
      return BigInt(row.revision) + BigInt(passed - 1) * BigInt(row.width) + BigInt(row.slot)
    })
    for (const at of edges) {
      if (at > now && at < quote.expiresAt.getTime()) quote.expiresAt = new Date(at)
    }
    return quote
  }
}
