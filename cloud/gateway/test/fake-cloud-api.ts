import { isDeepStrictEqual } from 'node:util'
import type { Quote } from '../../api/src/contracts/ledger.ts'
import { checked, FakePricing, measure } from '../../api/test/fake-pricing.ts'
import type {
  Authorization, CallRef, GatewayCloudApi, GatewayKind, Hold, Identity, Model,
  Release, ReleaseReason, Reservation, Settlement, Usage,
} from '../src/contracts/cloud-api.ts'

type Session = Identity & { expiresAt: Date }
type Access = Omit<Authorization, 'models'> & {
  models: Partial<Record<GatewayKind, readonly string[]>>
  expiresAt: Date
}
type Entry = {
  accountId: string
  ref: CallRef
  request: { entitlementVersion: bigint; model: Model; limits: Usage }
  reservation: Reservation
  rules: Quote['rules']
  period: string
  expiresAt: Date
  deadline: number
  final?: { usage: Usage; provider: string; receipt: Settlement } | { reason: ReleaseReason; receipt: Release }
}

function month(date: Date) {
  return date.toISOString().slice(0, 7)
}

function replay<T>(same: boolean, receipt: T) {
  if (!same) throw new Error('Conflicting replay')
  return structuredClone(receipt)
}

function find(holds: Map<string, Entry>, accountId: string, ref: CallRef) {
  return [...holds.values()].find(row =>
    row.accountId === accountId && row.ref.kind === ref.kind && row.ref.id === ref.id)
}

/** Serialized transactions publish a snapshot only on success. Pricing belongs to CLD-API. */
export class FakeCloudApi implements GatewayCloudApi<symbol> {
  readonly sessions = new Map<string, Session>()
  readonly access = new Map<string, Access>()
  readonly credits = new Map<string, bigint>()
  readonly pricing: FakePricing
  private committed = new Map<string, Entry>()
  private pending: { tx: symbol; holds: Map<string, Entry> } | undefined
  private queue = Promise.resolve()

  constructor(readonly now: Date) {
    this.pricing = new FakePricing(now)
  }

  transact<T>(run: (tx: symbol) => Promise<T>): Promise<T> {
    const result = this.queue.then(async () => {
      const tx = Symbol()
      const holds = structuredClone(this.committed)
      this.pending = { tx, holds }
      try {
        const value = await run(tx)
        this.committed = holds
        return value
      } finally {
        this.pending = undefined
      }
    })
    // The caller receives the rejection. Later transactions can still commit.
    this.queue = result.then(() => {}, () => {})
    return result
  }

  private holds(tx: symbol) {
    if (this.pending?.tx !== tx) throw new Error('Inactive transaction')
    return this.pending.holds
  }

  private entry(tx: symbol, holdId: string) {
    const entry = this.holds(tx).get(holdId)
    if (!entry) throw new Error('Unknown hold')
    return entry
  }

  async authenticate(token: string, deviceId: string): Promise<Identity> {
    const session = this.sessions.get(token)
    if (!session || session.deviceId !== deviceId || session.expiresAt <= this.now) throw new Error('Invalid session')
    return { accountId: session.accountId, deviceId: session.deviceId }
  }

  private decision(accountId: string, kind: GatewayKind, model: string): Authorization {
    const access = this.access.get(accountId)
    const models = access?.models[kind]
    if (!access || access.expiresAt <= this.now || !models?.includes(model)) throw new Error('Not entitled')
    const { tier, concurrency, priority, entitlementVersion } = access
    return { models: [...models], tier, concurrency, priority, entitlementVersion }
  }

  async authorize(accountId: string, kind: GatewayKind, model: string) {
    return this.decision(accountId, kind, model)
  }

  overview(accountId: string, period = month(this.now)) {
    return this.summary(this.committed, accountId, period)
  }

  private summary(holds: Map<string, Entry>, accountId: string, period: string) {
    let balance = this.credits.get(accountId) ?? 0n
    let held = 0n
    let usage = 0n
    for (const entry of holds.values()) {
      if (entry.accountId !== accountId) continue
      if (!entry.final) held += entry.reservation.H
      else if (entry.final.receipt.status === 'settled') {
        balance -= entry.final.receipt.C
        if (entry.period === period) usage += entry.final.receipt.C
      }
    }
    return { balance, held, available: balance - held, usage }
  }

  async reserve(tx: symbol, accountId: string, ref: CallRef, entitlementVersion: bigint, model: Model, limits: Usage) {
    const holds = this.holds(tx)
    const existing = find(holds, accountId, ref)
    const request = { entitlementVersion, model, limits }
    if (existing) return replay(isDeepStrictEqual(existing.request, request), existing.reservation)
    const kind = model.taskKind
    if (kind !== 'llm' && kind !== 'image' && kind !== 'video') throw new Error('Unsupported kind')
    if (ref.kind !== (kind === 'llm' ? 'llm' : 'media')) throw new Error('Mismatched ref')
    const access = this.decision(accountId, kind, model.model)
    if (access.entitlementVersion !== entitlementVersion) throw new Error('Reauthorize')
    const { H, rules, priceVersion } = this.pricing.snapshot(model, access.tier, limits)
    const period = month(this.now)
    if (this.summary(holds, accountId, period).available < H) throw new Error('Insufficient credits')
    const holdId = Bun.randomUUIDv7('hex', this.now.getTime())
    const expiresAt = new Date(this.now.getTime() + 60_000)
    const reservation = { holdId, H, priceVersion, expiresAt }
    holds.set(holdId, structuredClone({
      accountId, ref, request, reservation, rules, period, expiresAt, deadline: this.now.getTime() + 600_000,
    }))
    return reservation
  }

  async renew(tx: symbol, holdId: string, expiresAt: Date) {
    const entry = this.entry(tx, holdId)
    if (entry.final || this.now >= entry.expiresAt || !Number.isFinite(expiresAt.getTime())) {
      throw new Error('Invalid renewal')
    }
    entry.expiresAt = new Date(Math.max(entry.expiresAt.getTime(), Math.min(entry.deadline, expiresAt.getTime())))
    return new Date(entry.expiresAt)
  }

  async settle(tx: symbol, holdId: string, usage: Usage, provider: string): Promise<Settlement> {
    const entry = this.entry(tx, holdId)
    if (entry.final) {
      if (!('usage' in entry.final)) throw new Error('Already released')
      return replay(entry.final.provider === provider && isDeepStrictEqual(entry.final.usage, usage), entry.final.receipt)
    }
    if (!provider.trim()) throw new Error('Missing provider receipt')
    for (const [metric, limit] of Object.entries(entry.request.limits)) {
      const value = usage[metric as keyof Usage]
      if (value === undefined || checked(value) > limit) throw new Error('Usage outside reservation')
    }
    const actual = { ...usage }
    if (actual.input_tokens !== undefined && actual.cached_tokens !== undefined) {
      actual.input_tokens -= checked(actual.cached_tokens)
    }
    const { H: C } = measure(entry.rules, actual)
    if (C > entry.reservation.H) throw new Error('Excess charge')
    const receipt: Settlement = {
      status: 'settled', transactionId: Bun.randomUUIDv7('hex', this.now.getTime()), C, releasedAmount: entry.reservation.H - C,
    }
    entry.final = structuredClone({ usage, provider, receipt })
    return receipt
  }

  async release(tx: symbol, holdId: string, reason: ReleaseReason): Promise<Release> {
    const entry = this.entry(tx, holdId)
    if (entry.final) {
      if (!('reason' in entry.final)) throw new Error('Already settled')
      return replay(entry.final.reason === reason, entry.final.receipt)
    }
    if (reason === 'expired_unverified' && this.now < entry.expiresAt) throw new Error('Hold has not expired')
    const receipt: Release = { status: 'released', releasedAmount: entry.reservation.H }
    entry.final = { reason, receipt }
    return { ...receipt }
  }

  async lookup(accountId: string, ref: CallRef): Promise<Hold | null> {
    const entry = find(this.committed, accountId, ref)
    if (!entry) return null
    return structuredClone({
      ...entry.reservation, expiresAt: entry.expiresAt, ...(entry.final?.receipt ?? { status: 'held' as const }),
    })
  }
}
