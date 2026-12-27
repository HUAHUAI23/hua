import type { Metric, PriceSpec, PricingRule } from './billing.ts'

export type CallRef = { kind: 'llm' | 'media'; id: string }
/** `spec` carries validated generation parameters, never a price tier chosen by the client. */
export type Model = { model: string; provider: string; taskKind: string; spec?: PriceSpec; priceVersion?: bigint }
/** Input includes cache hits. For limits, output_tokens represents max_tokens. */
export type Usage = Partial<Record<Metric, bigint>>
export type GrantSource = { kind: 'top_up'; orderId: string } | { kind: 'monthly'; periodId: string; month: number }

export interface Quote {
  priceVersion: bigint
  expiresAt: Date
  rules: PricingRule[]
  items: { metric: Metric; quantity: bigint; amount: bigint }[]
  H: bigint
}

export interface Pricing {
  quote(model: Model, tier: string, limits: Usage): Promise<Quote>
}

export type Reservation = { holdId: string; H: bigint; priceVersion: bigint; expiresAt: Date }
export type Settlement = { status: 'settled'; transactionId: string; C: bigint; releasedAmount: bigint }
export type Release = { status: 'released'; releasedAmount: bigint }
export type Hold = Reservation & ({ status: 'held' } | Settlement | Release)
/** At expiry, reconciliation may close unverified usage at the platform's expense. */
export type ReleaseReason = 'failed_unbilled' | 'cancelled_unbilled' | 'expired_unverified'
export type Grant = { transactionId: string; balance: bigint }

/**
 * What the gateway reports about the call behind an overdue hold. The gateway ends a call and its hold
 * in one transaction, so `closed` means the hold is no longer open. `running` needs verifiable progress:
 * a live lease or a scheduled provider check. Only sent calls with an idle, unknown outcome enter
 * `review`. An early inspection reports `unsent` so the patrol can wait without alerting.
 */
export type CallState = 'closed' | 'running' | 'review' | 'unsent' | 'unverified'
/** Implemented by the gateway. Only the expiry check may close a call. Early inspection is read-only. */
export type CallCheck = (accountId: string, ref: CallRef) => Promise<CallState>

/** Tx belongs to the caller's gateway transaction. Only verified usage and grant sources may cross this interface. */
export interface Ledger<Tx> {
  reserve(tx: Tx, accountId: string, ref: CallRef, entitlementVersion: bigint, model: Model, limits: Usage): Promise<Reservation>
  renew(tx: Tx, holdId: string, expiresAt: Date): Promise<Date>
  settle(tx: Tx, holdId: string, usage: Usage, provider: string): Promise<Settlement>
  release(tx: Tx, holdId: string, reason: ReleaseReason): Promise<Release>
  lookup(accountId: string, ref: CallRef): Promise<Hold | null>
  grant(tx: Tx, accountId: string, source: GrantSource): Promise<Grant>
}
