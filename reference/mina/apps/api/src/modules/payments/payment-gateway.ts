/**
 * What the payment kernel needs from a provider (docs/design/payments). A gateway translates one
 * provider's protocol into these shapes; it never touches the database and never decides a
 * state transition. Adding WeChat Pay or Stripe is one more implementation of this interface.
 */
import type { PaymentCheckout, PaymentCurrency, PaymentEnvironment, PaymentProvider } from '@mina/contracts/modules/payments'
import type { z } from 'zod'

/** A trade as the provider sees it. */
export type TradeState =
  /** Payable and not paid. `exists` is false when the provider has no trade yet (Alipay: nobody scanned). */
  | { state: 'waiting'; exists: boolean; providerState?: string }
  | { state: 'paid'; providerTradeId: string; paidAmountMinor: number; paidAt?: string; payer?: string; providerState: string }
  | { state: 'closed'; providerTradeId?: string; providerState: string }

/**
 * The result of withdrawing a payable trade. `refunded`: it had been paid and the provider gave
 * the money back. `recheck`: the provider refused because the trade moved on; query again.
 */
export type WithdrawOutcome = 'closed' | 'refunded' | 'recheck'

export interface GatewayTrade {
  tradeNo: string
  amountMinor: number
  currency: PaymentCurrency
  description: string
  expiresAt: Date
}

export interface GatewayNotification {
  tradeNo: string
  /** The provider's id for this notification, used to journal repeats once. */
  eventId?: string
  trade: TradeState
}

/** One configured method, ready to talk to its provider. */
export interface GatewaySession {
  create(trade: GatewayTrade): Promise<{ checkout: PaymentCheckout }>
  query(tradeNo: string): Promise<TradeState>
  withdraw(tradeNo: string): Promise<WithdrawOutcome>
  /** Verifies and reads a notification body; throws `NOTIFY_SIGNATURE_INVALID` when it does not verify. */
  parseNotification(body: string, headers?: Record<string, string>): GatewayNotification
  /** What the provider expects back, so it stops (or keeps) retrying. */
  acknowledge(ok: boolean): string
  /** Proves the keys work with one harmless signed call. */
  test(): Promise<void>
}

export interface PaymentGateway<Config = unknown, Secret = unknown> {
  provider: PaymentProvider
  configSchema: z.ZodType<Config>
  /** The complete secret a method needs before it can be enabled. */
  secretSchema: z.ZodType<Secret>
  /** Throws `PaymentGatewayError` naming the field when a key cannot be loaded. */
  validateSecret(secret: Secret): void
  /** A recognisable, non-secret fragment of the keys for the console. */
  keyPreview(secret: Secret): string
  open(method: { environment: PaymentEnvironment; config: Config; secret: Secret }): GatewaySession
}

/**
 * A provider failure. `retryable` failures (network, provider busy) are retried by the scheduler;
 * the others need an administrator (bad keys) or end the attempt.
 */
export class PaymentGatewayError extends Error {
  readonly code: string
  readonly retryable: boolean
  readonly detail: string | undefined
  /** The configuration field at fault, for key errors. */
  readonly field: string | undefined

  constructor(code: string, options: { retryable: boolean; detail?: string; field?: string }) {
    super(options.detail ? `${code}: ${options.detail}` : code)
    this.name = 'PaymentGatewayError'
    this.code = code
    this.retryable = options.retryable
    this.detail = options.detail
    this.field = options.field
  }
}

export const gatewayErrorCode = (error: unknown): string =>
  error instanceof PaymentGatewayError ? error.code : 'PAYMENT_GATEWAY_FAILED'

export class PaymentGatewayRegistry {
  readonly #gateways = new Map<PaymentProvider, PaymentGateway>()

  constructor(gateways: readonly PaymentGateway[]) {
    for (const gateway of gateways) this.#gateways.set(gateway.provider, gateway)
  }

  get(provider: PaymentProvider): PaymentGateway | undefined { return this.#gateways.get(provider) }
  has(provider: PaymentProvider): boolean { return this.#gateways.has(provider) }
}
