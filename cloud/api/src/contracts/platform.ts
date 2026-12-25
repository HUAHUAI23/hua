import { z } from 'zod'
import { pricingRule } from './billing.ts'
import { amount, order, plan, positive } from './commerce.ts'

const key = z.string().min(1)
const utc = z.iso.datetime()
const kind = z.enum(['models', 'pricing', 'prompts', 'templates'])
export const catalogQuery = z.strictObject({ kinds: z.array(kind).min(1), since: amount })
export const clientQuery = z.strictObject({ platform: key, arch: key, channel: key })
const manifest = z.object({
  kind, version: positive, url: z.httpUrl(), length: positive,
  sha256: z.string().regex(/^[a-f0-9]{64}$/), published_at: utc, kid: key, signature: key,
})
const client = clientQuery.extend({ version: key, minimum_version: key, mandatory: z.boolean(), notes: z.string() })
const configuration = { expected_version: amount, enabled: z.boolean() }
const [membership, space, credits] = plan.options
const identity = { product_id: true, version: true } as const
const product = z.discriminatedUnion('kind', [
  membership.omit(identity).extend({ quotas: membership.shape.quotas.strict() }).strict(),
  space.omit(identity).strict(),
  credits.omit(identity).strict(),
])

export const platformSchemas = {
  Catalog: z.object({ items: z.array(manifest) }),
  ClientRelease: client.strip().extend(manifest.omit({ kind: true, version: true }).shape),
  PutProduct: z.strictObject({ ...configuration, product }),
  PutPricingRule: z.strictObject({ expected_version: amount, rule: pricingRule }),
  PutPaymentMethod: z.strictObject({ ...configuration, provider: key, merchant_id: key, key_ref: key }),
  ConfigurationVersion: z.object({ version: positive }),
  PaymentMethodStatus: z.object({ version: positive, enabled: z.boolean(), provider: key }),
  PaymentSync: z.object({ payment_id: z.uuid(), order_id: z.uuid(), status: order.shape.payment_status }),
  PublishCatalog: z.strictObject({ kind, artifact_ref: key.describe('Validated public artifact. Basic prompt packs only.') }),
  PublishClient: client.extend({ artifact_ref: key }),
  CatalogManifest: manifest,
}

const event = z.object({ event_id: z.uuid(), occurred_at: utc })
const state = event.extend({ account_id: z.uuid(), version: positive })
export const domainEvent = z.discriminatedUnion('type', [
  event.extend({ type: z.literal('identity.device_revoked'), user_id: z.uuid(), device_id: z.uuid() }),
  event.extend({ type: z.literal('payments.changed'), ...platformSchemas.PaymentSync.shape }),
  state.extend({
    type: z.literal('growth.entitlements_changed'), space_quota_bytes: amount, next_change_at: utc.nullable(),
  }),
  state.extend({
    type: z.literal('billing.changed'), ref_id: z.uuid(), change: z.enum(['grant', 'reserve', 'settle', 'release']),
  }),
  event.extend({ type: z.literal('catalog.published'), kind, version: positive }),
])

/** Consumers deduplicate by event_id and reload account state on version gaps. */
export type DomainEvent = z.infer<typeof domainEvent>
export type CatalogManifest = z.infer<typeof manifest>
export type ClientRelease = z.infer<typeof platformSchemas.ClientRelease>

/** Only the gateway may request entitled plaintext. Do not persist it or return it over HTTP. */
export interface PromptResolver {
  resolvePrompt(accountId: string, packKey: string, version: bigint): Promise<string>
}
