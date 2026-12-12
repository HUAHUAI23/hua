import type { AdminPricingRuleListQuery } from '@mina/contracts/modules/admin'
import type { PricingRule } from '@mina/contracts/modules/pricing'
import { PricingRuleSchema } from '@mina/contracts/modules/pricing'
import { and, asc, desc, eq, gt, isNotNull, isNull, lte, ne, sql, type SQL } from 'drizzle-orm'

import type { MinaDbClient } from '../../db/client'
import { pricingRules } from '../../db/schema'
import type {
  AdminPricingIdentityQuery,
  AdminPricingModelAggregate,
  AdminPricingRepository,
  AdminPricingRuleListResult,
  AdminPricingRuleRecord,
  AdminPricingRuleWrite,
} from './admin-pricing.repository'

type PricingRuleRow = typeof pricingRules.$inferSelect

const toIso = (value: Date): string => value.toISOString()

const escapeLike = (value: string): string => value.replace(/[\\%_]/g, (match) => `\\${match}`)

const recordFromRow = (row: PricingRuleRow): AdminPricingRuleRecord => ({
  rule: PricingRuleSchema.parse({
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
  }),
  updatedAt: toIso(row.updatedAt),
})

const rowValues = (rule: PricingRule, now: string) => ({
  activeFrom: new Date(rule.activeFrom),
  activeTo: rule.activeTo ? new Date(rule.activeTo) : null,
  billingMetric: rule.billingMetric,
  currency: rule.currency,
  id: rule.id,
  model: rule.model,
  pricingKey: rule.pricingKey ?? null,
  priority: rule.priority,
  provider: rule.provider,
  taskKind: rule.taskKind,
  unitPrice: rule.unitPrice.toString(),
  updatedAt: new Date(now),
})

/**
 * The administration console's view of the price book. Reads are deliberately
 * wider than the runtime's: the console sorts and filters on a rule's *window*,
 * which the hot pricing paths only ever evaluate for "now".
 */
export class DrizzleAdminPricingRepository implements AdminPricingRepository {
  constructor(private readonly db: MinaDbClient) {}

  async countRules(at: Date): Promise<{ activeRuleCount: number; ruleCount: number }> {
    const [row] = await this.db
      .select({
        activeRuleCount: sql<number>`count(*) filter (where ${activeWindow(at)})::int`,
        ruleCount: sql<number>`count(*)::int`,
      })
      .from(pricingRules)
    return { activeRuleCount: row?.activeRuleCount ?? 0, ruleCount: row?.ruleCount ?? 0 }
  }

  async listModelAggregates(at: Date): Promise<AdminPricingModelAggregate[]> {
    const rows = await this.db
      .select({
        activeRuleCount: sql<number>`count(*)::int`,
        maxUnitPrice: sql<string>`max(${pricingRules.unitPrice})`,
        minUnitPrice: sql<string>`min(${pricingRules.unitPrice})`,
        model: pricingRules.model,
        provider: pricingRules.provider,
        taskKind: pricingRules.taskKind,
      })
      .from(pricingRules)
      .where(activeWindow(at))
      .groupBy(pricingRules.taskKind, pricingRules.provider, pricingRules.model)

    return rows.map((row) => ({
      activeRuleCount: Number(row.activeRuleCount),
      maxUnitPrice: Number(row.maxUnitPrice),
      minUnitPrice: Number(row.minUnitPrice),
      model: row.model,
      provider: row.provider,
      taskKind: row.taskKind,
    }))
  }

  async deleteRule(ruleId: string): Promise<boolean> {
    const deleted = await this.db
      .delete(pricingRules)
      .where(eq(pricingRules.id, ruleId))
      .returning({ id: pricingRules.id })
    return deleted.length > 0
  }

  async findRule(ruleId: string): Promise<AdminPricingRuleRecord | undefined> {
    const [row] = await this.db.select().from(pricingRules).where(eq(pricingRules.id, ruleId)).limit(1)
    return row ? recordFromRow(row) : undefined
  }

  async insertRule(input: AdminPricingRuleWrite): Promise<void> {
    await this.db.insert(pricingRules).values({
      ...rowValues(input.rule, input.now),
      createdAt: new Date(input.now),
    })
  }

  async listRules(query: AdminPricingRuleListQuery, at: Date): Promise<AdminPricingRuleListResult> {
    const where = buildRuleFilter(query, at)
    const [totalRow] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(pricingRules)
      .where(where)

    const rows = await this.db
      .select()
      .from(pricingRules)
      .where(where)
      .orderBy(...listOrderBy(query.sort))
      .limit(query.limit)
      .offset(query.offset)

    return { items: rows.map(recordFromRow), totalCount: totalRow?.count ?? 0 }
  }

  async listRulesForIdentity(query: AdminPricingIdentityQuery): Promise<AdminPricingRuleRecord[]> {
    const rows = await this.db
      .select()
      .from(pricingRules)
      .where(and(
        eq(pricingRules.taskKind, query.taskKind),
        eq(pricingRules.provider, query.provider),
        eq(pricingRules.model, query.model),
        eq(pricingRules.billingMetric, query.billingMetric),
        query.pricingKey === undefined
          ? isNull(pricingRules.pricingKey)
          : eq(pricingRules.pricingKey, query.pricingKey),
        ...(query.excludeRuleId ? [ne(pricingRules.id, query.excludeRuleId)] : []),
      ))
    return rows.map(recordFromRow)
  }

  async updateRule(input: AdminPricingRuleWrite): Promise<boolean> {
    const updated = await this.db
      .update(pricingRules)
      .set(rowValues(input.rule, input.now))
      .where(eq(pricingRules.id, input.rule.id))
      .returning({ id: pricingRules.id })
    return updated.length > 0
  }
}

/**
 * `active_from <= at < active_to`, the window pricing itself applies. The
 * comparisons go through Drizzle's operators rather than inline `${at}`: a bare
 * Date interpolated into a raw template reaches the driver unencoded, which
 * postgres-js rejects.
 */
const activeWindow = (at: Date): SQL =>
  sql`${lte(pricingRules.activeFrom, at)} and (${isNull(pricingRules.activeTo)} or ${gt(pricingRules.activeTo, at)})`

const buildRuleFilter = (query: AdminPricingRuleListQuery, at: Date): SQL | undefined => {
  const conditions: SQL[] = []

  if (query.search) {
    const pattern = `%${escapeLike(query.search)}%`
    conditions.push(sql`(
      ${pricingRules.model} ilike ${pattern} escape '\\'
      or ${pricingRules.provider} ilike ${pattern} escape '\\'
      or ${pricingRules.pricingKey} ilike ${pattern} escape '\\'
      or ${pricingRules.id} ilike ${pattern} escape '\\'
    )`)
  }
  if (query.taskKind) {
    conditions.push(eq(pricingRules.taskKind, query.taskKind))
  }
  if (query.provider) {
    conditions.push(eq(pricingRules.provider, query.provider))
  }
  if (query.billingMetric) {
    conditions.push(eq(pricingRules.billingMetric, query.billingMetric))
  }
  if (query.state === 'active') {
    conditions.push(activeWindow(at))
  }
  if (query.state === 'scheduled') {
    conditions.push(gt(pricingRules.activeFrom, at))
  }
  if (query.state === 'expired') {
    conditions.push(sql`${isNotNull(pricingRules.activeTo)} and ${lte(pricingRules.activeTo, at)}`)
  }

  return conditions.length > 0 ? and(...conditions) : undefined
}

const listOrderBy = (sort: AdminPricingRuleListQuery['sort']): SQL[] => {
  switch (sort) {
    case 'price_desc':
      return [desc(pricingRules.unitPrice), asc(pricingRules.id)]
    case 'price_asc':
      return [asc(pricingRules.unitPrice), asc(pricingRules.id)]
    case 'updated_desc':
      return [desc(pricingRules.updatedAt), asc(pricingRules.id)]
    default:
      // Grouped the way the table reads: one model's tiers stay together, and
      // the tier order inside a model is stable rather than insertion order.
      return [
        asc(pricingRules.taskKind),
        asc(pricingRules.provider),
        asc(pricingRules.model),
        sql`${pricingRules.pricingKey} asc nulls first`,
        asc(pricingRules.id),
      ]
  }
}
