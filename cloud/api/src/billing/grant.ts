import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { plan, type Plan } from '../contracts/commerce.ts'
import type { Grant, GrantSource, Ledger } from '../contracts/ledger.ts'
import type { DomainEvent } from '../contracts/platform.ts'
import { lockBillingAccount, type BillingTransaction } from './account.ts'

type MonthlySource = Extract<GrantSource, { kind: 'monthly' }>
type Membership = Extract<Plan, { kind: 'membership' }>
type BillingEvent = Extract<DomainEvent, { type: 'billing.changed' }>

export interface GrantServices {
  /** Growth verifies ownership and that this one-based month is due, including past months on catch-up. */
  dueMembership(tx: BillingTransaction, accountId: string, source: MonthlySource): Promise<Membership | null>
  /** Persist in the caller's transaction. Delivery happens only after commit. */
  enqueueEvent(tx: BillingTransaction, event: BillingEvent): Promise<void>
}

export class UnverifiedGrant extends Error {
  readonly code = 'HUA_PAYMENT_MISMATCH'
  constructor() {
    super('Unverified grant')
  }
}

async function paidCredits(tx: BillingTransaction, accountId: string, orderId: string) {
  const [order] = await tx.execute<{ product_id: string; snapshot: unknown; amount_minor: string }>(sql`
    SELECT product_id, snapshot, amount_minor::text FROM billing.billing_top_ups
    WHERE account_id = ${accountId} AND id = ${orderId} AND status = 'paid' AND grant_status <> 'granted'
    FOR UPDATE`)
  if (!order) throw new UnverifiedGrant()
  const product = plan.safeParse(order.snapshot)
  if (!product.success || product.data.kind !== 'credit_top_up' ||
      product.data.product_id !== order.product_id || product.data.price_minor !== order.amount_minor) {
    throw new UnverifiedGrant()
  }
  return BigInt(product.data.credits)
}

/** Caller owns the transaction and must roll it back on any failure, including event persistence. */
export class BillingGrants implements Pick<Ledger<BillingTransaction>, 'grant'> {
  constructor(private readonly services: GrantServices) {}

  private async credits(tx: BillingTransaction, accountId: string, source: GrantSource) {
    if (source.kind === 'top_up') return paidCredits(tx, accountId, source.orderId)
    const membership = await this.services.dueMembership(tx, accountId, source)
    if (!membership || source.month > membership.period_months) throw new UnverifiedGrant()
    return BigInt(membership.quotas.monthly_credits)
  }

  async grant(tx: BillingTransaction, accountId: string, source: GrantSource): Promise<Grant> {
    if (source.kind === 'monthly' && (!Number.isSafeInteger(source.month) || source.month < 1)) {
      throw new UnverifiedGrant()
    }
    const ref = source.kind === 'top_up' ? source.orderId : source.periodId
    const month = source.kind === 'top_up' ? 0 : source.month
    const account = await lockBillingAccount(tx, accountId)
    const [prior] = await tx.execute<{ id: string; balance_after: string }>(sql`
      SELECT id, balance_after::text FROM billing.billing_transactions
      WHERE account_id = ${account.accountId} AND type = 'grant'
        AND ref_kind = ${source.kind} AND ref_id = ${ref} AND month_index = ${month}`)
    if (prior) return { transactionId: prior.id, balance: BigInt(prior.balance_after) }

    const credits = await this.credits(tx, account.accountId, source)
    const balance = account.balance + credits
    const version = account.version + 1n
    const transactionId = uuidv7()
    const occurredAt = new Date().toISOString()
    await tx.execute(sql`
      UPDATE billing.credit_balances SET balance = ${String(balance)}, version = ${String(version)}
      WHERE account_id = ${account.accountId}`)
    await tx.execute(sql`
      INSERT INTO billing.billing_transactions
        (id, account_id, type, ref_kind, ref_id, month_index, delta, balance_after, occurred_at)
      VALUES (${transactionId}, ${account.accountId}, 'grant', ${source.kind}, ${ref}, ${month},
              ${String(credits)}, ${String(balance)}, ${occurredAt})`)
    if (source.kind === 'top_up') {
      await tx.execute(sql`
        UPDATE billing.billing_top_ups SET grant_status = 'granted'
        WHERE account_id = ${account.accountId} AND id = ${source.orderId}`)
    }
    await this.services.enqueueEvent(tx, {
      type: 'billing.changed', event_id: uuidv7(), occurred_at: occurredAt, change: 'grant',
      account_id: account.accountId, ref_id: ref, version: String(version),
    })
    return { transactionId, balance }
  }
}
