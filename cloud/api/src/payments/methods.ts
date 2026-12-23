import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { order } from '../contracts/commerce.ts'
import type { CloudDatabase } from '../db/client.ts'
import type { AdminOperations } from '../ops/admin.ts'
import { OpsError, putSetting } from '../ops/commands.ts'
import type { GatewaySession, PaymentGateway, PaymentProvider } from './gateway.ts'
import type { SecretBox } from './secret-box.ts'

type Reader = Pick<CloudDatabase, 'execute'>

interface Options {
  /** Implemented providers only. A missing one is rejected, never replaced by a simulation. */
  gateways: Partial<Record<PaymentProvider, PaymentGateway>>
  /** Provider credentials loaded at startup from the deployment's secret store, by `key_ref`. */
  credentials: ReadonlyMap<string, object>
  secrets: SecretBox
  /** Public API origin that receives provider callbacks. */
  publicBaseUrl: string
}

/** A sealed configuration opens only for the row and merchant it was written with. */
function context(id: string, provider: string, merchantId: string) {
  return JSON.stringify(['payments.method.v1', id, provider, merchantId])
}

function unavailable(field?: string) {
  return new OpsError('HUA_PAYMENT_UNAVAILABLE', field)
}

/** Payment channel configuration. Merchants and keys leave only as an open gateway session. */
export class PaymentMethods {
  readonly #options: Options

  constructor(options: Options) {
    this.#options = options
  }

  #seal(id: string, provider: PaymentProvider, merchantId: string, keyRef: string) {
    const gateway = this.#options.gateways[provider]
    if (!gateway) throw unavailable('provider')
    const credential = this.#options.credentials.get(keyRef)
    if (!credential) throw unavailable('key_ref')
    const config = gateway.configSchema.safeParse({ ...credential, merchant_id: merchantId })
    if (!config.success) throw new OpsError('HUA_API_BAD_REQUEST', String(config.error.issues[0]?.path[0] ?? 'key_ref'))
    return this.#options.secrets.seal(JSON.stringify(config.data), context(id, provider, merchantId))
  }

  /**
   * Append a version in the admin audit transaction. Enabling copies the referenced credential into
   * the version. Disabling needs no credential, so a channel can be stopped after its keys are gone.
   */
  readonly put: AdminOperations['putPaymentMethod'] = async (tx, key, input) => {
    const provider = order.shape.method_id.safeParse(input.provider)
    if (!provider.success) throw new OpsError('HUA_API_BAD_REQUEST', 'provider')
    const id = uuidv7()
    const sealed = input.enabled ? this.#seal(id, provider.data, input.merchant_id, input.key_ref) : null
    const { version } = await putSetting(tx, 'payment-methods/' + key, input.expected_version, { ref: id })
    await tx.execute(sql`
      UPDATE payments.payment_methods SET enabled = false, updated_at = now() WHERE method_key = ${key} AND enabled`)
    const inserted = await tx.execute(sql`
      INSERT INTO payments.payment_methods
        (id, method_key, version, provider, merchant_id, key_version, config_ciphertext, enabled)
      VALUES (${id}, ${key}, ${version}, ${provider.data}, ${input.merchant_id},
              ${sealed?.keyVersion ?? null}, ${sealed?.ciphertext ?? null}, ${input.enabled})
      ON CONFLICT DO NOTHING RETURNING id`)
    // Orders name only the provider, so each provider has at most one enabled channel.
    if (!inserted.length) throw new OpsError('HUA_PAYMENT_METHOD_CONFLICT', 'provider')
    return { version, enabled: input.enabled, provider: provider.data }
  }

  /** The channel version a new payment must record as its `method_id`. */
  async current(db: Reader, provider: PaymentProvider) {
    const [row] = await db.execute<{ id: string }>(sql`
      SELECT id FROM payments.payment_methods WHERE provider = ${provider} AND enabled`)
    if (!row) throw unavailable()
    return row.id
  }

  /**
   * Open the exact version recorded by a payment, even after it was replaced or disabled.
   * Read before the provider call, outside any transaction that holds locks.
   */
  async open(db: Reader, id: string): Promise<GatewaySession> {
    const [row] = await db.execute<{
      id: string; provider: PaymentProvider; merchant_id: string; key_version: string | null; config_ciphertext: Buffer | null
    }>(sql`
      SELECT id, provider, merchant_id, key_version, config_ciphertext FROM payments.payment_methods WHERE id = ${id}`)
    const gateway = row && this.#options.gateways[row.provider]
    if (!gateway || !row.key_version || !row.config_ciphertext) throw unavailable()
    let parsed: unknown
    try {
      const config = this.#options.secrets.open(
        { keyVersion: row.key_version, ciphertext: row.config_ciphertext }, context(row.id, row.provider, row.merchant_id))
      parsed = gateway.configSchema.parse(JSON.parse(config))
    } catch {
      // The encryption key version is not deployed, a stored platform certificate expired, or the row was altered.
      throw unavailable()
    }
    const notifyUrl = `${this.#options.publicBaseUrl}/v1/payments/notify/${row.provider}`
    return gateway.open(parsed, notifyUrl)
  }
}
