import { uuidv7 } from '@hua/ids'
import { sql, type SQL } from 'drizzle-orm'
import { order } from '../contracts/commerce.ts'
import type { AdminOperations } from '../ops/admin.ts'
import { OpsError, putSetting } from '../ops/commands.ts'
import { PaymentGatewayError, type GatewaySession, type PaymentGateway, type PaymentProvider } from './gateway.ts'
import type { SecretBox } from './secret-box.ts'

export interface PaymentMethodReader {
  execute(query: SQL): PromiseLike<readonly Record<string, unknown>[]>
}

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

const sessionColumns = sql`id, provider, merchant_id, key_version, config_ciphertext`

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

  /**
   * The channel version a new payment must record as its `method_id`. A provider this process cannot
   * open is unavailable even when enabled, so no order is stored for it.
   */
  async current(db: PaymentMethodReader, provider: PaymentProvider) {
    if (!this.#options.gateways[provider]) throw unavailable()
    const [row] = await db.execute(sql`
      SELECT id FROM payments.payment_methods WHERE provider = ${provider} AND enabled`)
    if (typeof row?.id !== 'string') throw unavailable()
    return row.id
  }

  /**
   * Open the exact version recorded by a payment, even after it was replaced or disabled.
   * Read before the provider call, outside any transaction that holds locks.
   */
  async open(db: PaymentMethodReader, id: string): Promise<GatewaySession> {
    const [row] = await db.execute(sql`
      SELECT ${sessionColumns} FROM payments.payment_methods WHERE id = ${id}`)
    return this.#session(row)
  }

  /** The latest readable credentials for the same trades, even after new orders were disabled. */
  async replacement(db: PaymentMethodReader, provider: PaymentProvider, id: string, identity: string) {
    for await (const candidate of this.openAll(db, provider)) {
      if (candidate.id === id) break
      if (candidate.session.identity === identity) return candidate.session
    }
    return undefined
  }

  /** Readable versions, enabled first and then newest first. */
  async *openAll(db: PaymentMethodReader, provider: PaymentProvider): AsyncGenerator<{ id: string; session: GatewaySession }> {
    const rows = await db.execute(sql`
      SELECT ${sessionColumns} FROM payments.payment_methods
      WHERE provider = ${provider} AND config_ciphertext IS NOT NULL ORDER BY enabled DESC, created_at DESC, id DESC`)
    for (const row of rows) {
      let session: GatewaySession
      try {
        session = this.#session(row)
      } catch (error) {
        if (!(error instanceof OpsError)) throw error
        console.error('Payment method cannot be opened', { methodId: row.id, code: error.code })
        continue
      }
      yield { id: String(row.id), session }
    }
  }

  /** The reply to a provider's callback. */
  acknowledge(provider: PaymentProvider, ok: boolean) {
    const gateway = this.#options.gateways[provider]
    if (!gateway) throw unavailable()
    return gateway.acknowledge(ok)
  }

  #session(row: Record<string, unknown> | undefined): GatewaySession {
    const provider = order.shape.method_id.safeParse(row?.provider)
    const gateway = provider.success ? this.#options.gateways[provider.data] : undefined
    if (
      !provider.success
      || !gateway
      || typeof row?.id !== 'string'
      || typeof row.merchant_id !== 'string'
      || typeof row.key_version !== 'string'
      || !(row.config_ciphertext instanceof Uint8Array)
    ) {
      throw unavailable()
    }
    let parsed: unknown
    try {
      const ciphertext = Buffer.isBuffer(row.config_ciphertext) ? row.config_ciphertext : Buffer.from(row.config_ciphertext)
      const config = this.#options.secrets.open(
        { keyVersion: row.key_version, ciphertext },
        context(row.id, provider.data, row.merchant_id),
      )
      parsed = gateway.configSchema.parse(JSON.parse(config))
    } catch {
      // The encryption key version is not deployed, a stored platform certificate expired, or the row was altered.
      throw unavailable()
    }
    const notifyUrl = `${this.#options.publicBaseUrl}/v1/payments/notify/${provider.data}`
    return gateway.open(parsed, notifyUrl)
  }
}

/**
 * Call a provider with the payment's pinned channel version. When the provider refuses those keys
 * or signs a reply they cannot verify, retry once with the latest readable credentials for the same
 * merchant, app and environment, including after new orders were disabled.
 * @param db Database reader used to load sealed `payments.payment_methods` rows.
 * @param methods Configured payment channel manager.
 * @param payment Payment routing fields identifying its pinned channel version and trade number.
 * @param call Provider operation to run with the opened gateway session.
 * @returns Result of the provider operation.
 */
export async function callPaymentMethod<T>(
  db: PaymentMethodReader,
  methods: Pick<PaymentMethods, 'open' | 'replacement'>,
  payment: { readonly methodId: string; readonly provider: PaymentProvider; readonly tradeNo: string },
  call: (session: GatewaySession, tradeNo: string) => Promise<T>,
): Promise<T> {
  const pinned = await methods.open(db, payment.methodId)
  try {
    return await call(pinned, payment.tradeNo)
  } catch (error) {
    // A provider that already dropped the old keys refuses them, or signs answers they cannot verify.
    const refused = error instanceof PaymentGatewayError && (!error.retryable || error.code.endsWith('SIGNATURE_INVALID'))
    if (!refused) throw error
    const current = await methods.replacement(db, payment.provider, payment.methodId, pinned.identity)
    if (!current) throw error
    return await call(current, payment.tradeNo)
  }
}
