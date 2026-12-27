/** Local operator configuration. Omitted keys are untouched. Each applied change and its audit commit together. */
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { channelSetting, channelSettings, putChannel } from '../../../gateway/src/channels/settings.ts'
import { hashOpaqueToken } from '../auth/crypto.ts'
import { latestCatalog } from '../catalog/latest.ts'
import { pricingRule, type PricingRule } from '../contracts/billing.ts'
import { platformSchemas } from '../contracts/platform.ts'
import type { CloudDatabase } from '../db/client.ts'
import { productSettings, putProduct } from '../growth/products.ts'
import { putPricingRule } from '../pricing/admin.ts'
import { auditWrite, type AdminOperations } from './admin.ts'
import type { OpsTransaction } from './commands.ts'

const name = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}$/)
const models = z.array(z.strictObject({
  id: z.string().trim().min(1).max(200), name: z.string().trim().min(1).max(200), kind: z.enum(['llm', 'image', 'video']),
})).max(1000).refine(items => new Set(items.map(item => item.id)).size === items.length)

export const configuration = z.strictObject({
  products: z.record(name, platformSchemas.PutProduct.omit({ expected_version: true })).default({}),
  pricing_rules: z.record(name, pricingRule).default({}),
  channels: z.record(z.uuid().refine(id => id === id.toLowerCase()), channelSetting).default({}),
  models: models.optional(),
}).refine(input => input.models || Object.keys(input.products).length || Object.keys(input.pricing_rules).length
  || Object.keys(input.channels).length)

type Configuration = z.infer<typeof configuration>

async function prices(tx: OpsTransaction) {
  return tx.execute<{ id: string; version: string; value: PricingRule }>(sql`
    SELECT rule_key AS id, version::text, jsonb_build_object(
      'model', model_key, 'provider', provider, 'task_kind', task_kind, 'tier', tier, 'metric', metric,
      'unit', unit::text, 'unit_price', unit_price::text,
      'starts_at', to_char(starts_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'ends_at', to_char(ends_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    ) || CASE WHEN spec = '{}' THEN '{}'::jsonb ELSE jsonb_build_object('spec', spec) END AS value
    FROM billing.pricing_rules WHERE NOT superseded ORDER BY rule_key`)
}

/** Only public settings and the latest signed model manifest are returned. */
export async function currentConfiguration(tx: OpsTransaction) {
  const products = await productSettings(tx)
  const pricing_rules = await prices(tx)
  const channels = await channelSettings(tx)
  const [manifest] = await latestCatalog(tx, { kinds: ['models'], since: '0' })
  return { products, pricing_rules, channels, models: manifest ?? null }
}

interface Change {
  operation: 'putProduct' | 'putPricingRule' | 'putChannel' | 'publishCatalog'
  id: string
  version: string
  before: object | null
  after: object
  write: () => Promise<string>
}

interface Options {
  actor: string
  apply: boolean
  credential: Parameters<typeof putChannel>[4]
  publisher: (bytes: Buffer) => Promise<AdminOperations['publishCatalog']>
  report: (changes: Omit<Change, 'write'>[]) => void
}

function normalize(rule: PricingRule) {
  // Preserve sub-millisecond inputs so the writer rejects them instead of silently rounding.
  const utc = (value: string) => /\.\d{3}0*[1-9]/.test(value) ? value : new Date(value).toISOString()
  return { ...rule, starts_at: utc(rule.starts_at), ends_at: rule.ends_at && utc(rule.ends_at) }
}

async function plan(tx: OpsTransaction, input: Configuration, options: Options) {
  const current = await currentConfiguration(tx)
  const changes: Change[] = []
  for (const [id, after] of Object.entries(input.products)) {
    const row = current.products.find(item => item.id === id)
    if (isDeepStrictEqual(row?.value, after)) continue
    const version = row?.version ?? '0'
    changes.push({
      operation: 'putProduct', id, version, before: row?.value ?? null, after,
      write: async () => (await putProduct(tx, id, { expected_version: version, ...after })).version,
    })
  }
  for (const [id, rule] of Object.entries(input.pricing_rules)) {
    const row = current.pricing_rules.find(item => item.id === id)
    const after = normalize(rule)
    if (isDeepStrictEqual(row?.value, after)) continue
    const version = row?.version ?? '0'
    changes.push({
      operation: 'putPricingRule', id, version, before: row?.value ?? null, after,
      write: async () => (await putPricingRule(tx, id, { expected_version: version, rule })).version,
    })
  }
  for (const [id, after] of Object.entries(input.channels)) {
    const row = current.channels.find(item => item.id === id)
    if (isDeepStrictEqual(row?.value, after)) continue
    changes.push({
      operation: 'putChannel', id, version: row?.version ?? '0', before: row?.value ?? null, after,
      write: () => putChannel(tx, id, row, after, options.credential),
    })
  }
  if (input.models) {
    const bytes = Buffer.from(JSON.stringify({ models: input.models }))
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const manifest = current.models
    if (sha256 !== manifest?.sha256) changes.push({
      operation: 'publishCatalog', id: 'models', version: manifest?.version ?? '0',
      before: manifest && { sha256: manifest.sha256 }, after: { sha256, models: input.models },
      write: async () => {
        const publisher = await options.publisher(bytes)
        const publish = await publisher.prepare({ kind: 'models', artifact_ref: 'models.json' })
        return (await publisher.read(tx, await publish(tx))).version
      },
    })
  }
  return changes
}

/** Serialize the diff and its writes. A check runs the same validations and rolls back before returning. */
export async function configure(db: CloudDatabase, input: Configuration, options: Options) {
  const checked = new Error('Preflight complete')
  try {
    await db.transaction(async tx => {
      await tx.execute(sql`LOCK TABLE ops.platform_settings, billing.pricing_rules, gateway.platform_ai_channels,
        catalog.catalog_releases IN SHARE ROW EXCLUSIVE MODE`)
      const changes = await plan(tx, input, options)
      options.report(changes.map(({ write: _, ...change }) => change))
      for (const change of changes) {
        const version = await change.write()
        await auditWrite(tx, options.actor, change.operation, hashOpaqueToken(change.id), 200, Object.keys(change.after), version)
      }
      if (!options.apply) throw checked
    })
  } catch (error) {
    if (error !== checked) throw error
  }
}
