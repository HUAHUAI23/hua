import type { PricingRule } from '@mina/contracts/modules/pricing'
import { PricingRuleSchema } from '@mina/contracts/modules/pricing'
import { and, desc, eq, gt, inArray, isNull, lte, or } from 'drizzle-orm'

import type { MinaDbClient } from '../../db/client'
import { pricingRules } from '../../db/schema'
import { PRICING_DEFAULT_MODEL, type PricingRepository, type PricingRuleMatchQuery } from './pricing.repository'

type PricingRuleRow = typeof pricingRules.$inferSelect

const toIso = (value: Date): string => value.toISOString()

const pricingRuleFromRow = (row: PricingRuleRow): PricingRule =>
  PricingRuleSchema.parse({
    id: row.id,
    taskKind: row.taskKind,
    provider: row.provider,
    model: row.model,
    ...(row.pricingKey ? { pricingKey: row.pricingKey } : {}),
    billingMetric: row.billingMetric,
    unitPrice: Number(row.unitPrice),
    currency: row.currency,
    activeFrom: toIso(row.activeFrom),
    ...(row.activeTo ? { activeTo: toIso(row.activeTo) } : {}),
    priority: row.priority,
  })

export class DrizzlePricingRepository implements PricingRepository {
  constructor(private readonly db: MinaDbClient) {}

  async listRules(): Promise<PricingRule[]> {
    const rows = await this.db.select().from(pricingRules).orderBy(desc(pricingRules.priority))
    return rows.map(pricingRuleFromRow)
  }

  async listMatchingRules(query: PricingRuleMatchQuery): Promise<PricingRule[]> {
    const rows = await this.db
      .select()
      .from(pricingRules)
      .where(and(
        eq(pricingRules.taskKind, query.taskKind),
        eq(pricingRules.provider, query.provider),
        inArray(pricingRules.model, [query.model, PRICING_DEFAULT_MODEL]),
        eq(pricingRules.billingMetric, query.billingMetric),
      ))
      .orderBy(desc(pricingRules.priority))
    return rows.map(pricingRuleFromRow)
  }

  async listActiveModelKeys(at: Date): Promise<string[]> {
    const rows = await this.db
      .selectDistinct({
        model: pricingRules.model,
        provider: pricingRules.provider,
        taskKind: pricingRules.taskKind,
      })
      .from(pricingRules)
      .where(and(
        lte(pricingRules.activeFrom, at),
        or(isNull(pricingRules.activeTo), gt(pricingRules.activeTo, at)),
      ))
    return rows.map((row) => `${row.taskKind}:${row.provider}:${row.model}`)
  }
}
