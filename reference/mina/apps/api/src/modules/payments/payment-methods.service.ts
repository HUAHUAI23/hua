/**
 * Administration of payment methods: which are offered, with which keys. Secrets are sealed with
 * the platform keyring (AAD `payment-method:<id>`) and never leave the server.
 */
import {
  IMPLEMENTED_PAYMENT_PROVIDERS,
  PaymentMethodViewSchema,
  SavePaymentMethodSchema,
  SetPaymentMethodEnabledSchema,
  UpdatePaymentMethodSchema,
  type PaymentMethodListResponse,
  type PaymentProvider,
  type PaymentMethodView,
  type PublicPaymentMethod,
  type SavePaymentMethod,
  type SetPaymentMethodEnabled,
  type TestPaymentMethodResponse,
  type UpdatePaymentMethod,
} from '@mina/contracts/modules/payments'

import type { MinaDbClient } from '../../db/client'
import { authEvents } from '../../db/schema'
import type { SecretBox } from '../../lib/crypto/secret-box'
import { HttpError } from '../../lib/http/http-error'
import type { AuthActor } from '../accounts/auth-context'
import { assertAdmin } from '../accounts/authorization'
import { PaymentGatewayError, type GatewaySession, type PaymentGateway, type PaymentGatewayRegistry } from './payment-gateway'
import type { PaymentsRepository, StoredPaymentMethod } from './payments.repository'

const aad = (id: string) => `payment-method:${id}`
/** One fixed address per provider, so it can be filled in before a method exists. */
export const notifyPathOf = (provider: PaymentProvider) => `/api/payments/notify/${provider}`

const notFound = () => new HttpError(404, 'PAYMENT_METHOD_NOT_FOUND', {
  fallbackMessage: 'Payment method not found.',
  messageKey: 'api_error_payment_method_not_found',
})
const conflict = () => new HttpError(409, 'PAYMENT_METHOD_CONFLICT', {
  fallbackMessage: 'This payment method changed. Reload before saving again.',
  messageKey: 'api_error_payment_method_conflict',
})
const incomplete = () => new HttpError(400, 'PAYMENT_METHOD_INCOMPLETE', {
  fallbackMessage: 'Complete the payment provider credentials before enabling it.',
  messageKey: 'api_error_payment_method_incomplete',
})
const keyInvalid = (field: string) => new HttpError(400, 'PAYMENT_METHOD_KEY_INVALID', {
  fallbackMessage: `The payment credential ${field} could not be read. Paste it again as it was issued.`,
  messageKey: 'api_error_payment_method_key_invalid',
  params: { field },
})
const secretsUnavailable = () => new HttpError(503, 'PAYMENT_SECRETS_UNAVAILABLE', {
  fallbackMessage: 'Secret encryption is not configured on this server, so payment keys cannot be stored.',
  messageKey: 'api_error_payment_secrets_unavailable',
})

export interface OpenedMethod {
  method: StoredPaymentMethod
  gateway: PaymentGateway
  session: GatewaySession
}

export class PaymentMethodsService {
  constructor(
    private readonly db: MinaDbClient,
    private readonly repository: PaymentsRepository,
    private readonly gateways: PaymentGatewayRegistry,
    private readonly secretBox: SecretBox,
    private readonly secretsAvailable: boolean,
  ) {}

  async list(actor: AuthActor): Promise<PaymentMethodListResponse> {
    assertAdmin(actor)
    return { items: (await this.repository.listMethods()).map(method => this.#view(method)), secretsAvailable: this.secretsAvailable }
  }

  async create(actor: AuthActor, raw: SavePaymentMethod): Promise<PaymentMethodView> {
    assertAdmin(actor)
    if (!this.secretsAvailable) throw secretsUnavailable()
    const input = SavePaymentMethodSchema.parse(raw)
    const gateway = this.#gateway(input.provider)
    const id = `pm_${crypto.randomUUID()}`
    const secret = this.#completeSecret(gateway, input.secret)
    if (Object.values(input.secret).some(Boolean) && !secret) throw incomplete()
    const method = await this.repository.insertMethod({
      id,
      provider: input.provider,
      name: input.name,
      enabled: false,
      environment: input.environment,
      config: gateway.configSchema.parse(input.config) as Record<string, unknown>,
      secret: secret ? this.secretBox.seal(JSON.stringify(secret), aad(id)) : null,
      keyPreview: secret ? gateway.keyPreview(secret) : null,
      updatedByUserId: actor.userId,
    })
    await this.#audit(actor, 'payment_method.create', { methodId: id, provider: input.provider, environment: input.environment })
    return this.#view(method)
  }

  async update(actor: AuthActor, methodId: string, raw: UpdatePaymentMethod): Promise<PaymentMethodView> {
    assertAdmin(actor)
    const { method: input, expectedRevision } = UpdatePaymentMethodSchema.parse(raw)
    const current = await this.#require(methodId)
    if (current.provider !== input.provider) throw notFound()
    const gateway = this.#gateway(input.provider)
    // Keys not sent keep their saved value.
    const merged = { ...this.#openSecret(current), ...Object.fromEntries(Object.entries(input.secret).filter(([, value]) => value)) }
    const secret = this.#completeSecret(gateway, merged)
    const keysChanged = Object.values(input.secret).some(Boolean)
    // Keys are stored as a complete pair, never half of one.
    if ((current.enabled || keysChanged) && !secret) throw incomplete()
    if (keysChanged && !this.secretsAvailable) throw secretsUnavailable()
    const updated = await this.repository.updateMethod(methodId, expectedRevision, {
      name: input.name,
      environment: input.environment,
      config: gateway.configSchema.parse(input.config) as Record<string, unknown>,
      ...(keysChanged && secret ? { secret: this.secretBox.seal(JSON.stringify(secret), aad(methodId)), keyPreview: gateway.keyPreview(secret) } : {}),
      // Merchant/app/notification changes also invalidate the previous connection check.
      ...(keysChanged || current.environment !== input.environment || JSON.stringify(current.config) !== JSON.stringify(input.config) ? { status: 'untested' as const, lastErrorCode: null, checkedAt: null } : {}),
      updatedByUserId: actor.userId,
    })
    if (!updated) throw conflict()
    await this.#audit(actor, 'payment_method.update', { methodId, environment: input.environment, keysChanged })
    return this.#view(updated)
  }

  async setEnabled(actor: AuthActor, methodId: string, raw: SetPaymentMethodEnabled): Promise<PaymentMethodView> {
    assertAdmin(actor)
    const input = SetPaymentMethodEnabledSchema.parse(raw)
    const current = await this.#require(methodId)
    if (input.enabled) this.open(current)
    const updated = await this.repository.updateMethod(methodId, input.expectedRevision, { enabled: input.enabled, updatedByUserId: actor.userId })
    if (!updated) throw conflict()
    await this.#audit(actor, input.enabled ? 'payment_method.enable' : 'payment_method.disable', { methodId })
    return this.#view(updated)
  }

  /** Soft delete: payments made through it can still be checked and closed. */
  async remove(actor: AuthActor, methodId: string, expectedRevision: number): Promise<void> {
    assertAdmin(actor)
    await this.#require(methodId)
    const updated = await this.repository.updateMethod(methodId, expectedRevision, { enabled: false, deletedAt: new Date(), updatedByUserId: actor.userId })
    if (!updated) throw conflict()
    await this.#audit(actor, 'payment_method.delete', { methodId })
  }

  async test(actor: AuthActor, methodId: string): Promise<TestPaymentMethodResponse> {
    assertAdmin(actor)
    const current = await this.#require(methodId)
    let errorCode: string | undefined
    let detail: string | undefined
    try {
      await this.open(current).session.test()
    } catch (error) {
      errorCode = error instanceof PaymentGatewayError ? error.code : error instanceof HttpError ? error.code : 'PAYMENT_GATEWAY_FAILED'
      detail = error instanceof PaymentGatewayError ? error.detail : error instanceof Error ? error.message : undefined
    }
    const checked = await this.repository.recordMethodCheck(methodId, errorCode ? 'failing' : 'ok', errorCode ?? null)
    return { ok: !errorCode, ...(errorCode ? { errorCode } : {}), ...(detail ? { detail: detail.slice(0, 300) } : {}), item: this.#view(checked ?? current) }
  }

  /** What a payer can choose from. */
  async checkoutMethods(): Promise<PublicPaymentMethod[]> {
    return (await this.repository.listMethods())
      .filter(method => method.enabled && method.secret && this.gateways.has(method.provider))
      .map(method => ({ id: method.id, provider: method.provider, name: method.name }))
  }

  /** Methods with usable keys that a provider's notification may come from. */
  async openAll(provider: PaymentProvider): Promise<OpenedMethod[]> {
    const opened: OpenedMethod[] = []
    for (const method of await this.repository.listMethodsOf(provider)) {
      try { opened.push(this.open(method)) } catch { /* no keys yet: cannot have sent anything */ }
    }
    return opened
  }

  async find(methodId: string): Promise<StoredPaymentMethod | undefined> {
    return this.repository.findMethod(methodId)
  }

  /** A ready session for a method, deleted or disabled: open payments still need their keys. */
  open(method: StoredPaymentMethod): OpenedMethod {
    const gateway = this.#gateway(method.provider)
    const secret = this.#completeSecret(gateway, this.#openSecret(method))
    if (!secret) throw incomplete()
    const config = gateway.configSchema.parse(method.config)
    return { method, gateway, session: gateway.open({ environment: method.environment, config, secret }) }
  }

  async #require(methodId: string): Promise<StoredPaymentMethod> {
    const method = await this.repository.findMethod(methodId)
    if (!method || method.deleted) throw notFound()
    return method
  }

  #gateway(provider: StoredPaymentMethod['provider']): PaymentGateway {
    const gateway = (IMPLEMENTED_PAYMENT_PROVIDERS as readonly string[]).includes(provider) ? this.gateways.get(provider) : undefined
    if (!gateway) throw notFound()
    return gateway
  }

  #openSecret(method: StoredPaymentMethod): Record<string, unknown> {
    if (!method.secret) return {}
    return JSON.parse(this.secretBox.open(method.secret, aad(method.id))) as Record<string, unknown>
  }

  /** The full secret when every key is present and loads; undefined while keys are missing. */
  #completeSecret(gateway: PaymentGateway, candidate: Record<string, unknown>): unknown {
    const parsed = gateway.secretSchema.safeParse(candidate)
    if (!parsed.success) {
      // Keys that were sent must be readable even while others are still missing.
      return undefined
    }
    try {
      gateway.validateSecret(parsed.data)
    } catch (error) {
      if (error instanceof PaymentGatewayError) throw keyInvalid(error.field ?? 'secret')
      throw error
    }
    return parsed.data
  }

  #view(method: StoredPaymentMethod): PaymentMethodView {
    const gateway = this.gateways.get(method.provider)
    const config = gateway?.configSchema.safeParse(method.config)
    // Credentials are always saved as a complete set. Listing needs no secret decryption.
    const saved = Boolean(method.secret)
    return PaymentMethodViewSchema.parse({
      id: method.id,
      provider: method.provider,
      name: method.name,
      enabled: method.enabled,
      environment: method.environment,
      config: (config?.success ? config.data : method.config) as PaymentMethodView['config'],
      secrets: method.provider === 'alipay'
        ? { privateKey: saved, alipayPublicKey: saved }
        : {
            merchantPrivateKey: saved,
            merchantCertificateSerialNumber: saved,
            apiV3Key: saved,
            platformPublicKey: saved,
            platformKeyId: saved,
          },
      ...(method.keyPreview ? { keyPreview: method.keyPreview } : {}),
      status: method.status,
      ...(method.lastErrorCode ? { lastErrorCode: method.lastErrorCode } : {}),
      ...(method.checkedAt ? { checkedAt: method.checkedAt } : {}),
      notifyPath: notifyPathOf(method.provider),
      position: method.position,
      revision: method.revision,
      createdAt: method.createdAt,
      updatedAt: method.updatedAt,
    })
  }

  async #audit(actor: AuthActor, action: string, metadata: Record<string, unknown>): Promise<void> {
    await this.db.insert(authEvents).values({ id: `auth_event_${crypto.randomUUID()}`, kind: 'admin_moderation', userId: actor.userId, metadata: { action, ...metadata } })
  }
}
