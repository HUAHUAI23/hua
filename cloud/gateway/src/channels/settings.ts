/** Server-side provisioning. No credential or encrypted envelope is read back by the operator. */
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { amount } from '../../../api/src/contracts/commerce.ts'
import { OpsError, type OpsTransaction } from '../../../api/src/ops/commands.ts'
import type { ChannelKeyring } from './keyring.ts'
import { insertRevision, retire } from './platform.ts'

const name = z.string().trim().min(1).max(200)
const capabilities = z.strictObject({
  max_output_tokens: z.int().positive().optional(),
  tools: z.boolean().optional(),
  inputs: z.array(name).optional(),
})
const route = z.strictObject({ alias: name.optional(), weight: amount.optional(), capabilities })

export const channelSetting = z.discriminatedUnion('enabled', [
  z.strictObject({ enabled: z.literal(false) }),
  z.strictObject({
    enabled: z.literal(true),
    upstream: z.httpUrl().refine(value => {
      const url = new URL(value)
      return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash
    }),
    format: name, weight: amount, key_ref: name,
    models: z.record(name, route).refine(models => Object.keys(models).length > 0),
  }),
]).refine(value => !value.enabled || value.format !== 'openai-chat'
  || Object.values(value.models).every(model => model.capabilities.max_output_tokens !== undefined))

type Setting = z.infer<typeof channelSetting>

/** Includes disabled channels so re-enabling never reuses an old revision. */
export async function channelSettings(tx: OpsTransaction) {
  return tx.execute<{ id: string; version: string; value: Setting }>(sql`
    SELECT c.channel_id AS id, c.revision::text AS version,
      CASE WHEN NOT enabled THEN '{"enabled":false}'::jsonb ELSE jsonb_build_object(
        'enabled', true, 'upstream', upstream, 'format', format, 'weight', c.weight::text, 'key_ref', credential_ref,
        'models', coalesce((
          SELECT jsonb_object_agg(m.model_key, jsonb_strip_nulls(jsonb_build_object(
            'alias', c.model_aliases->m.model_key, 'weight', r.weight::text, 'capabilities', m.capabilities)))
          FROM gateway.ai_model_capabilities m
          LEFT JOIN gateway.platform_ai_model_routes r USING (channel_id, model_key)
          WHERE m.channel_id = c.channel_id
        ), '{}'::jsonb)
      ) END AS value
    FROM (SELECT DISTINCT ON (channel_id) channel_id, revision, enabled, upstream, format, weight, credential_ref, model_aliases
          FROM gateway.platform_ai_channels ORDER BY channel_id, revision DESC) c
    ORDER BY c.channel_id`)
}

/** Run with the channel table locked from the version read through commit. */
export async function putChannel(
  tx: OpsTransaction, channelId: string, current: { version: string; value: Setting } | undefined,
  setting: Setting, credential: (ref: string) => { keys: ChannelKeyring; bytes: Buffer },
) {
  const revision = BigInt(current?.version ?? '0')
  if (current?.value.enabled && !await retire(tx, { channelId, revision })) throw new OpsError('HUA_ADMIN_VERSION_CONFLICT')
  if (!setting.enabled) {
    if (!current) throw new OpsError('HUA_API_BAD_REQUEST')
    return current.version
  }

  const { upstream, format, weight, key_ref, models } = setting
  const modelAliases = Object.fromEntries(Object.entries(models).flatMap(([model, entry]) => entry.alias ? [[model, entry.alias]] : []))
  const { keys, bytes } = credential(key_ref)
  try {
    await insertRevision(tx, keys, { channelId, revision: revision + 1n }, {
      upstream, format, modelAliases, weight: BigInt(weight),
    }, bytes, key_ref)
  } finally {
    bytes.fill(0)
  }
  await tx.execute(sql`DELETE FROM gateway.ai_model_capabilities WHERE channel_id = ${channelId}`)
  await tx.execute(sql`DELETE FROM gateway.platform_ai_model_routes WHERE channel_id = ${channelId}`)
  for (const [model, entry] of Object.entries(models)) {
    await tx.execute(sql`INSERT INTO gateway.ai_model_capabilities (id, channel_id, model_key, capabilities)
      VALUES (${uuidv7()}, ${channelId}, ${model}, ${JSON.stringify(entry.capabilities)}::jsonb)`)
    if (entry.weight !== undefined) {
      await tx.execute(sql`INSERT INTO gateway.platform_ai_model_routes (id, channel_id, model_key, weight)
        VALUES (${uuidv7()}, ${channelId}, ${model}, ${entry.weight})`)
    }
  }
  return String(revision + 1n)
}
