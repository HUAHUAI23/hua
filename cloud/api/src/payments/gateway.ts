import { createHash } from 'node:crypto'
import type { z } from 'zod'
import type { Order } from '../contracts/commerce.ts'

export type PaymentProvider = Order['method_id']

/** A trade as the provider sees it. Adapters reject facts that belong to another merchant, app or trade. */
export type TradeState =
  /** Not paid yet. `exists` is false while the provider has no trade, such as an Alipay code nobody scanned. */
  | { state: 'waiting'; exists: boolean; providerState?: string }
  | {
    state: 'paid'; providerTradeId: string; paidAmountMinor: bigint; currency: 'CNY'
    paidAt?: string; providerState: string
  }
  | { state: 'closed'; providerTradeId?: string; providerState: string }

/**
 * `refunded` means the trade had been paid and the provider returned the money.
 * `recheck` means the trade already left the waiting state, so query it again.
 */
export type WithdrawOutcome = 'closed' | 'refunded' | 'recheck'

export interface GatewayTrade {
  tradeNo: string
  amountMinor: bigint
  currency: 'CNY'
  description: string
  expiresAt: Date
}

export interface GatewayNotification {
  tradeNo: string
  /** Deduplicates repeats per provider. Falls back to `tradeFactId` when the provider sends no ID. */
  eventId: string
  trade: TradeState
}

/** One configured merchant. Calls reach the provider, so never hold a transaction across them. */
export interface GatewaySession {
  /** The merchant, app and environment, without any key. Equal values address the same trades. */
  readonly identity: string
  /** Returns the text to encode as an in-app QR code. */
  create(trade: GatewayTrade): Promise<{ checkout: { kind: 'qr'; content: string } }>
  query(tradeNo: string): Promise<TradeState>
  withdraw(tradeNo: string): Promise<WithdrawOutcome>
  /** Takes the raw body and lowercase header names. Throws `NOTIFY_*` when it cannot be trusted. */
  parseNotification(body: string, headers: Readonly<Record<string, string>>): GatewayNotification
}

/** Translates one provider's protocol. It never touches the database or decides a state transition. */
export interface PaymentGateway<Config = unknown> {
  /** Validates `merchant_id` and the provider credential together, including that the keys load. */
  configSchema: z.ZodType<Config>
  open(config: Config, notifyUrl: string): GatewaySession
  /** The callback reply. Success stops retries, so send it only after the outcome is committed. */
  acknowledge(ok: boolean): { status: number; body: string; contentType: string }
}

/** Retry `retryable` failures by the original trade number. Others need an operator. */
export class PaymentGatewayError extends Error {
  constructor(readonly code: string, readonly retryable: boolean, readonly detail?: string) {
    super(detail ? `${code}: ${detail}` : code)
    this.name = 'PaymentGatewayError'
  }
}

/** Identifies the same trade fact across repeated queries or notifications without an event ID. */
export function tradeFactId(tradeNo: string, trade: TradeState) {
  const facts = trade.state === 'paid'
    ? [trade.providerTradeId, String(trade.paidAmountMinor), trade.currency]
    : trade.state === 'closed' ? [trade.providerTradeId ?? null] : [trade.exists]
  const content = JSON.stringify([tradeNo, trade.state, trade.providerState ?? null, ...facts])
  return 'fact:' + createHash('sha256').update(content).digest('hex')
}
