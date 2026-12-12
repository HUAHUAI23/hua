/** 维护平台默认价格规则，不创建或修改任何用户、账户及登录凭据。 */
import { inArray, like, or, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'

import { apiEnv } from '../config/env'
import { createDefaultPricingRules } from '../modules/pricing/pricing.repository'
import { normalizePostgresUrl } from './database-url'
import { pricingRules } from './schema'

const pg = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
const db = drizzle({ client: pg })

const obsoletePricingRuleIds = [
  'price_volcengine_lumina_j_480p_duration',
  'price_volcengine_lumina_j_720p_duration',
  'price_volcengine_lumina_j_fast_480p_duration',
  'price_volcengine_lumina_j_fast_720p_duration',
]
const obsoletePricingRuleModelPrefixes = [
  'jimeng-video%',
  'doubao-seedance-1-0-pro%',
]
const pricingRuleValues = createDefaultPricingRules().map((rule) => ({
  id: rule.id,
  taskKind: rule.taskKind,
  provider: rule.provider,
  model: rule.model,
  pricingKey: rule.pricingKey ?? null,
  billingMetric: rule.billingMetric,
  unitPrice: String(rule.unitPrice),
  currency: rule.currency,
  activeFrom: new Date(rule.activeFrom),
  activeTo: rule.activeTo ? new Date(rule.activeTo) : null,
  priority: rule.priority,
}))

try {
  await db.delete(pricingRules).where(or(
    inArray(pricingRules.id, obsoletePricingRuleIds),
    ...obsoletePricingRuleModelPrefixes.map((prefix) => like(pricingRules.model, prefix)),
  ))

  await db
    .insert(pricingRules)
    .values(pricingRuleValues)
    .onConflictDoUpdate({
      target: pricingRules.id,
      set: {
        taskKind: sql`excluded.task_kind`,
        provider: sql`excluded.provider`,
        model: sql`excluded.model`,
        pricingKey: sql`excluded.pricing_key`,
        billingMetric: sql`excluded.billing_metric`,
        unitPrice: sql`excluded.unit_price`,
        currency: sql`excluded.currency`,
        activeFrom: sql`excluded.active_from`,
        activeTo: sql`excluded.active_to`,
        priority: sql`excluded.priority`,
        updatedAt: new Date(),
      },
    })

  console.log(`Seeded ${pricingRuleValues.length} pricing rules.`)
} finally {
  await pg.end({ timeout: 1 })
}
