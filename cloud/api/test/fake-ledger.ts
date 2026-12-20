import { isDeepStrictEqual } from 'node:util'
import { uuidv7 } from '@hua/ids'
import type { PricingRule, Transaction } from '../src/contracts/billing.ts'
import type {
  CallRef, Grant, GrantSource, Hold, Ledger, Model, Release, ReleaseReason, Reservation, Settlement, Usage,
} from '../src/contracts/ledger.ts'
import type { DomainEvent } from '../src/contracts/platform.ts'
import { checked, FakePricing, measure } from './fake-pricing.ts'

type Account = { balance: bigint; version: bigint; transactions: Transaction[] }
type Entry = {
  accountId: string
  ref: CallRef
  request: { entitlementVersion: bigint; model: Model; limits: Usage }
  reservation: Reservation
  expiresAt: Date
  deadline: number
  rules: PricingRule[]
  final?: { receipt: Settlement; usage: Usage; provider: string } | { receipt: Release; reason: ReleaseReason }
}

function replay<T>(original: object, request: object, receipt: T) {
  if (!isDeepStrictEqual(original, request)) throw new Error('Conflicting replay')
  return structuredClone(receipt)
}

function sourceKey(accountId: string, source: GrantSource) {
  return JSON.stringify(source.kind === 'top_up'
    ? [accountId, source.kind, source.orderId]
    : [accountId, source.kind, source.periodId, source.month])
}

/** Each mutation finishes synchronously before yielding. The fake has no database transaction. */
export class FakeLedger implements Ledger<void> {
  private readonly accounts = new Map<string, Account>()
  private readonly holds = new Map<string, Entry>()
  private readonly sources = new Map<string, bigint>()
  private readonly grants = new Map<string, Grant>()
  readonly events: DomainEvent[] = []
  readonly pricing: FakePricing
  readonly entitlements = new Map<string, { tier: string; version: bigint }>()

  constructor(private readonly now: Date) {
    this.pricing = new FakePricing(now)
  }

  private account(id: string) {
    const account = this.accounts.get(id) ?? { balance: 0n, version: 0n, transactions: [] }
    this.accounts.set(id, account)
    return account
  }

  private changed(accountId: string, refId: string, change: 'grant' | 'reserve' | 'settle' | 'release') {
    const account = this.account(accountId)
    account.version++
    this.events.push({
      type: 'billing.changed', event_id: uuidv7(), occurred_at: this.now.toISOString(),
      account_id: accountId, version: String(account.version), ref_id: refId, change,
    })
  }

  overview(accountId: string) {
    const { balance, transactions } = this.account(accountId)
    let held = 0n
    for (const entry of this.holds.values()) {
      if (entry.accountId === accountId && !entry.final) held += entry.reservation.H
    }
    const month = this.now.toISOString().slice(0, 7)
    const usage = transactions.filter(row => row.type === 'settle' && row.occurred_at.startsWith(month))
      .reduce((total, row) => total - BigInt(row.delta), 0n)
    return { balance: String(balance), held: String(held), available: String(balance - held), monthly_usage: String(usage) }
  }

  transactions(accountId: string) {
    return structuredClone(this.account(accountId).transactions)
  }

  seedGrant(accountId: string, source: GrantSource, credits: bigint) {
    this.sources.set(sourceKey(accountId, source), checked(credits))
  }

  async grant(_tx: void, accountId: string, source: GrantSource) {
    const key = sourceKey(accountId, source)
    const cached = this.grants.get(key)
    if (cached) return { ...cached }
    const credits = this.sources.get(key)
    if (credits === undefined) throw new Error('Unverified grant')
    const account = this.account(accountId)
    const refId = source.kind === 'top_up' ? source.orderId : source.periodId
    const transactionId = uuidv7()
    account.balance = checked(account.balance + credits)
    const result = { transactionId, balance: account.balance }
    account.transactions.push({
      transaction_id: transactionId, occurred_at: this.now.toISOString(), type: 'grant',
      ref_id: refId, delta: String(credits), balance_after: String(account.balance), usage: [],
    })
    this.changed(accountId, refId, 'grant')
    this.grants.set(key, result)
    return { ...result }
  }

  private find(accountId: string, ref: CallRef) {
    return [...this.holds.values()].find(row =>
      row.accountId === accountId && row.ref.kind === ref.kind && row.ref.id === ref.id)
  }

  private get(id: string) {
    const entry = this.holds.get(id)
    if (!entry) throw new Error('Unknown hold')
    return entry
  }

  async reserve(_tx: void, accountId: string, ref: CallRef, entitlementVersion: bigint, model: Model, limits: Usage) {
    const existing = this.find(accountId, ref)
    const request = { entitlementVersion, model, limits }
    if (existing) return replay(existing.request, request, existing.reservation)
    const access = this.entitlements.get(accountId)
    if (access?.version !== entitlementVersion) throw new Error('Reauthorize')
    const { rules, priceVersion, H } = this.pricing.snapshot(model, access.tier, limits)
    if (BigInt(this.overview(accountId).available) < H) throw new Error('Insufficient credits')
    const holdId = uuidv7()
    const expiresAt = new Date(this.now.getTime() + 60_000)
    const reservation = { holdId, H, priceVersion, expiresAt }
    this.holds.set(holdId, structuredClone({
      accountId, ref, request, reservation, expiresAt, deadline: this.now.getTime() + 600_000, rules,
    }))
    this.changed(accountId, ref.id, 'reserve')
    return reservation
  }

  async renew(_tx: void, holdId: string, expiresAt: Date) {
    const entry = this.get(holdId)
    if (entry.final || !Number.isFinite(expiresAt.getTime())) throw new Error('Invalid renewal')
    entry.expiresAt = new Date(Math.max(entry.expiresAt.getTime(), Math.min(entry.deadline, expiresAt.getTime())))
    return new Date(entry.expiresAt)
  }

  async lookup(accountId: string, ref: CallRef): Promise<Hold | null> {
    const entry = this.find(accountId, ref)
    if (!entry) return null
    return structuredClone({
      ...entry.reservation, expiresAt: entry.expiresAt, ...(entry.final?.receipt ?? { status: 'held' as const }),
    })
  }

  async settle(_tx: void, holdId: string, usage: Usage, provider: string) {
    const entry = this.get(holdId)
    if (entry.final) {
      if (!('usage' in entry.final)) throw new Error('Already released')
      return replay({ usage: entry.final.usage, provider: entry.final.provider }, { usage, provider }, entry.final.receipt)
    }
    const { accountId, request: { limits, model }, ref, reservation } = entry
    if (!provider.trim()) throw new Error('Missing provider receipt')
    for (const [metric, limit] of Object.entries(limits)) {
      const quantity = usage[metric as keyof Usage]
      if (quantity === undefined || checked(quantity) > limit) throw new Error('Usage outside reservation')
    }
    const actual = { ...usage }
    if (actual.input_tokens !== undefined && actual.cached_tokens !== undefined) {
      actual.input_tokens -= checked(actual.cached_tokens)
    }
    const { H: C, items } = measure(entry.rules, actual)
    if (C > reservation.H) throw new Error('Excess charge')
    const account = this.account(accountId)
    const receipt: Settlement = { status: 'settled', transactionId: uuidv7(), C, releasedAmount: reservation.H - C }
    account.balance -= C
    account.transactions.push({
      type: 'settle', transaction_id: receipt.transactionId, ref_id: ref.id, occurred_at: this.now.toISOString(),
      delta: String(-C), balance_after: String(account.balance), model: model.model, provider: model.provider,
      usage: items.map(({ metric, quantity }) => ({ metric, quantity: String(quantity) })),
    })
    entry.final = structuredClone({ receipt, usage, provider })
    this.changed(accountId, ref.id, 'settle')
    return receipt
  }

  async release(_tx: void, holdId: string, reason: ReleaseReason) {
    const entry = this.get(holdId)
    if (entry.final) {
      if (!('reason' in entry.final)) throw new Error('Already settled')
      return replay({ reason: entry.final.reason }, { reason }, entry.final.receipt)
    }
    if (reason === 'expired_unverified' && this.now < entry.expiresAt) {
      throw new Error('Hold has not expired')
    }
    const receipt: Release = { status: 'released', releasedAmount: entry.reservation.H }
    entry.final = { receipt, reason }
    this.changed(entry.accountId, entry.ref.id, 'release')
    return { ...receipt }
  }
}
