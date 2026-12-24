import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import type { AdminOperations } from '../ops/admin.ts'
import { OpsError } from '../ops/commands.ts'
import { supportsMetric } from './quote.ts'

// Quotes use Date. Only trailing zeros may follow the millisecond digits in a UTC timestamp.
const subMillisecond = /\.\d{3}0*[1-9]/

/** Called inside the private admin transaction. A failed replacement must roll back the supersession. */
export const putPricingRule: AdminOperations['putPricingRule'] = async (tx, id, { expected_version, rule }) => {
  if (!supportsMetric(rule.task_kind, rule.metric)) throw new OpsError('HUA_API_BAD_REQUEST')
  if (subMillisecond.test(rule.starts_at) || (rule.ends_at && subMillisecond.test(rule.ends_at))) {
    throw new OpsError('HUA_API_BAD_REQUEST')
  }

  if (rule.spec && rule.task_kind !== 'image' && rule.task_kind !== 'video') throw new OpsError('HUA_API_BAD_REQUEST')

  // Serialize configuration writes without blocking readers. Reserve one number
  // per tier/channel/spec at every possible window edge (two per current rule).
  await tx.execute(sql`LOCK TABLE billing.pricing_rules IN SHARE ROW EXCLUSIVE MODE`)
  const [state] = await tx.execute<{ current_version: string; next_revision: string }>(sql`
    SELECT coalesce(max(version) FILTER (WHERE rule_key = ${id}), 0)::text AS current_version,
           (coalesce(max(revision), 0) + 2 * count(*) * count(DISTINCT (tier, provider, spec)) + 1)::text AS next_revision
    FROM billing.pricing_rules WHERE NOT superseded`)
  if (!state || state.current_version !== expected_version || expected_version === '9223372036854775807') {
    throw new OpsError('HUA_ADMIN_VERSION_CONFLICT')
  }
  const version = String(BigInt(expected_version) + 1n)
  await tx.execute(sql`
    UPDATE billing.pricing_rules SET superseded = true WHERE rule_key = ${id} AND NOT superseded`)
  const spec = JSON.stringify(rule.spec ?? {})
  // Prices of one model must depend on the same parameters, otherwise a request could match two of them.
  const mixed = await tx.execute(sql`
    SELECT 1 FROM billing.pricing_rules
    WHERE NOT superseded AND model_key = ${rule.model} AND provider = ${rule.provider} AND task_kind = ${rule.task_kind}
      AND tier = ${rule.tier} AND metric = ${rule.metric} AND spec <> '{}' AND ${spec}::jsonb <> '{}'
      AND ARRAY(SELECT jsonb_object_keys(spec) ORDER BY 1) <> ARRAY(SELECT jsonb_object_keys(${spec}::jsonb) ORDER BY 1)
      AND tstzrange(starts_at, ends_at, '[)') && tstzrange(${rule.starts_at}::timestamptz, ${rule.ends_at}::timestamptz, '[)')
    LIMIT 1`)
  if (mixed.length) throw new OpsError('HUA_PRICING_CONFLICT')
  const inserted = await tx.execute(sql`
    INSERT INTO billing.pricing_rules
      (id, rule_key, version, revision, model_key, provider, task_kind, tier, metric, spec, unit, unit_price, starts_at, ends_at)
    VALUES (${uuidv7()}, ${id}, ${version}, ${state.next_revision}, ${rule.model}, ${rule.provider},
            ${rule.task_kind}, ${rule.tier}, ${rule.metric}, ${spec}::jsonb, ${rule.unit}, ${rule.unit_price}, ${rule.starts_at}, ${rule.ends_at})
    ON CONFLICT DO NOTHING RETURNING id`)
  if (!inserted.length) throw new OpsError('HUA_PRICING_CONFLICT')
  return { version }
}
