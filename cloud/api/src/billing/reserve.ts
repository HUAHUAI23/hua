import { isDeepStrictEqual } from 'node:util'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { priceSpec, pricingRule, type Metric } from '../contracts/billing.ts'
import { amount, positive } from '../contracts/commerce.ts'
import type { CallRef, Ledger, Model, Pricing, Reservation, Usage } from '../contracts/ledger.ts'
import type { DomainEvent } from '../contracts/platform.ts'
import { PostgresPricing } from '../pricing/postgres.ts'
import { checked, metrics } from '../pricing/quote.ts'
import { lockBillingAccount, type BillingTransaction } from './account.ts'

const MAX_INT64 = 9223372036854775807n
const DEFAULT_HOLD_TTL_MS = 60_000
const uuidSchema = z.uuid()

type BillingEvent = Extract<DomainEvent, { type: 'billing.changed' }>

/** Error codes raised by billing hold reservation checks. */
export type BillingErrorCode =
  | 'HUA_API_BAD_REQUEST'
  | 'HUA_ENTITLEMENT_REQUIRED'
  | 'HUA_BILLING_INSUFFICIENT'
  | 'HUA_BILLING_HOLD_CONFLICT'

/** Structured domain failure for billing ledger operations. */
export class BillingError extends Error {
  override readonly name = 'BillingError'

  constructor(
    readonly code: BillingErrorCode,
    message: string,
  ) {
    super(message)
  }
}

/** Validated per-metric usage limits stored in `billing.billing_holds.request`. */
export const holdLimitsSchema = z.strictObject({
  input_tokens: amount.optional(),
  cached_tokens: amount.optional(),
  output_tokens: amount.optional(),
  images: amount.optional(),
  milliseconds: amount.optional(),
  calls: amount.optional(),
})

/** Validated request payload persisted in `billing.billing_holds.request`. */
export const holdRequestSchema = z.strictObject({
  entitlement_version: positive,
  model: z.strictObject({
    model: z.string().min(1),
    provider: z.string().min(1),
    task_kind: z.string().min(1),
    spec: priceSpec.optional(),
    price_version: positive.optional(),
  }),
  limits: holdLimitsSchema,
  price_version: positive,
  expires_at: z.iso.datetime(),
})

/** Validated pricing rules snapshot persisted in `billing.billing_holds.rules_snapshot`. */
export const holdRulesSnapshotSchema = z.array(pricingRule).min(1)

/** Parsed JSON structure of `billing.billing_holds.request`. */
export type HoldRequest = z.infer<typeof holdRequestSchema>

/** Verified online entitlement state required to admit a new billing hold. */
export interface OnlineEntitlement {
  readonly tier: string
  readonly version: bigint
}

/** Cross-domain collaborators called inside the caller's transaction during `reserve`. */
export interface ReserveServices {
  /**
   * Verify active online capability and model eligibility for `accountId` in `tx`.
   * Return `null` when the account has no active entitlement for `model`.
   */
  entitlement(tx: BillingTransaction, accountId: string, model: Model): Promise<OnlineEntitlement | null>
  /** Persist in the caller's transaction. Delivery happens only after commit. */
  enqueueEvent(tx: BillingTransaction, event: BillingEvent): Promise<void>
  /** Optional transactional pricing factory; defaults to `PostgresPricing` bound to `tx` and `clock`. */
  pricing?: (tx: BillingTransaction) => Pricing
  /** Epoch clock in milliseconds for pricing window checks and hold timestamps; defaults to `Date.now`. */
  clock?: () => number
  /** Initial hold lease duration in milliseconds; defaults to 60_000. */
  holdTtlMs?: number
}

function isPositiveInt64(value: unknown): value is bigint {
  return typeof value === 'bigint' && value >= 1n && value <= MAX_INT64
}

function isNonNegativeInt64(value: unknown): value is bigint {
  return typeof value === 'bigint' && value >= 0n && value <= MAX_INT64
}

function matchesStoredModel(stored: HoldRequest['model'], model: Model): boolean {
  const original: Model = {
    model: stored.model,
    provider: stored.provider,
    taskKind: stored.task_kind,
    ...(stored.spec && { spec: stored.spec }),
    ...(stored.price_version !== undefined && { priceVersion: BigInt(stored.price_version) }),
  }
  return isDeepStrictEqual({ ...model }, original)
}

function matchesStoredLimits(stored: HoldRequest['limits'], limits: Usage): boolean {
  const incomingEntries = Object.entries(limits)
  const storedEntries = Object.entries(stored).filter((entry): entry is [Metric, string] => entry[1] !== undefined)
  if (incomingEntries.length !== storedEntries.length) return false
  for (const [metric, value] of incomingEntries) {
    if (!isNonNegativeInt64(value) || !Object.hasOwn(stored, metric)) return false
    if (stored[metric as Metric] !== String(value)) return false
  }
  return true
}

function replayReservation(
  holdId: string,
  heldAmount: bigint,
  rawRequest: unknown,
  entitlementVersion: bigint,
  model: Model,
  limits: Usage,
): Reservation {
  const stored = holdRequestSchema.parse(rawRequest)
  const sameVersion = isPositiveInt64(entitlementVersion) && String(entitlementVersion) === stored.entitlement_version
  if (!sameVersion || !matchesStoredModel(stored.model, model) || !matchesStoredLimits(stored.limits, limits)) {
    throw new BillingError('HUA_BILLING_HOLD_CONFLICT', 'Conflicting reservation parameters')
  }
  return {
    holdId,
    H: heldAmount,
    priceVersion: BigInt(stored.price_version),
    expiresAt: new Date(stored.expires_at),
  }
}

function assertNewReservationInput(ref: CallRef, entitlementVersion: bigint, model: Model): void {
  if (!isPositiveInt64(entitlementVersion)) {
    throw new BillingError('HUA_API_BAD_REQUEST', 'Invalid entitlement version')
  }
  if (!model.model.trim() || !model.provider.trim() || !model.taskKind.trim()) {
    throw new BillingError('HUA_API_BAD_REQUEST', 'Invalid model')
  }
  if (Object.hasOwn(model, 'spec') && !priceSpec.safeParse(model.spec).success) {
    throw new BillingError('HUA_API_BAD_REQUEST', 'Invalid specification')
  }
  if (Object.hasOwn(model, 'priceVersion') && model.priceVersion === undefined) {
    throw new BillingError('HUA_API_BAD_REQUEST', 'Invalid price version')
  }
  if (model.priceVersion !== undefined && !isNonNegativeInt64(model.priceVersion)) {
    throw new BillingError('HUA_API_BAD_REQUEST', 'Invalid price version')
  }
  if (!Object.hasOwn(metrics, model.taskKind)) {
    throw new BillingError('HUA_API_BAD_REQUEST', 'Unknown task')
  }
  const expectedKind = model.taskKind === 'llm' ? 'llm' : 'media'
  if (ref.kind !== expectedKind) {
    throw new BillingError('HUA_API_BAD_REQUEST', 'Call reference kind does not match task kind')
  }
}

function serializeLimits(limits: Usage): Partial<Record<Metric, string>> {
  const serialized: Partial<Record<Metric, string>> = {}
  for (const [metric, value] of Object.entries(limits)) {
    if (!Object.hasOwn(holdLimitsSchema.shape, metric) || value === undefined) {
      throw new BillingError('HUA_API_BAD_REQUEST', 'Incomplete usage')
    }
    serialized[metric as Metric] = String(checked(value))
  }
  return serialized
}

/**
 * Sum all active (`status = 'held'`) hold amounts for `accountId` inside `tx`.
 * Callers enforcing admission must lock `billing.credit_balances` first via `lockBillingAccount`.
 * @param tx - Active PostgreSQL transaction.
 * @param accountId - Verified account UUID.
 * @returns Total currently held credits for `accountId`.
 */
export async function heldCredits(tx: BillingTransaction, accountId: string): Promise<bigint> {
  const [row] = await tx.execute<{ held: string }>(sql`
    SELECT coalesce(sum(amount), 0)::text AS held
    FROM billing.billing_holds
    WHERE account_id = ${accountId} AND status = 'held'`)
  return BigInt(row?.held ?? '0')
}

/**
 * Recomputes quote upper bounds and atomically freezes available credits under the account row lock.
 * Caller owns the transaction and must roll it back on any failure, including event persistence.
 */
export class BillingReserves implements Pick<Ledger<BillingTransaction>, 'reserve'> {
  private readonly clock: () => number
  private readonly holdTtlMs: number

  constructor(private readonly services: ReserveServices) {
    this.clock = services.clock ?? Date.now
    this.holdTtlMs = services.holdTtlMs ?? DEFAULT_HOLD_TTL_MS
    if (!Number.isSafeInteger(this.holdTtlMs) || this.holdTtlMs <= 0) {
      throw new RangeError('holdTtlMs must be a positive safe integer')
    }
  }

  /**
   * Replay an existing hold for `(accountId, ref)` or atomically recompute pricing and freeze `H` credits.
   * @param tx - Shared database transaction owned by the caller.
   * @param accountId - Authenticated account UUID.
   * @param ref - Stable call kind and UUID identifying the LLM call or media task.
   * @param entitlementVersion - Online entitlement version checked prior to freezing.
   * @param model - Target model, provider, task kind, and optional expected price version.
   * @param limits - Upper-bound metric quantities for the call.
   * @returns Frozen hold receipt with `holdId`, upper bound `H`, `priceVersion`, and initial `expiresAt`.
   */
  async reserve(
    tx: BillingTransaction,
    accountId: string,
    ref: CallRef,
    entitlementVersion: bigint,
    model: Model,
    limits: Usage,
  ): Promise<Reservation> {
    if (
      !uuidSchema.safeParse(accountId).success ||
      !uuidSchema.safeParse(ref.id).success ||
      (ref.kind !== 'llm' && ref.kind !== 'media')
    ) {
      throw new BillingError('HUA_API_BAD_REQUEST', 'Invalid call reference')
    }

    const account = await lockBillingAccount(tx, accountId)
    const [prior] = await tx.execute<{ id: string; amount: string; request: unknown }>(sql`
      SELECT id, amount::text, request
      FROM billing.billing_holds
      WHERE account_id = ${account.accountId} AND call_kind = ${ref.kind} AND call_id = ${ref.id}`)
    if (prior) {
      return replayReservation(prior.id, BigInt(prior.amount), prior.request, entitlementVersion, model, limits)
    }

    assertNewReservationInput(ref, entitlementVersion, model)

    const access = await this.services.entitlement(tx, account.accountId, model)
    if (!access || !access.tier.trim() || access.version !== entitlementVersion) {
      throw new BillingError('HUA_ENTITLEMENT_REQUIRED', 'Online entitlement verification failed')
    }

    const nowMs = this.clock()
    if (!Number.isSafeInteger(nowMs) || nowMs < 0) {
      throw new RangeError('Billing clock must return a non-negative safe integer timestamp')
    }

    const pricing = this.services.pricing ? this.services.pricing(tx) : new PostgresPricing(tx, () => nowMs)
    const quote = await pricing.quote(model, access.tier, limits)
    const serializedLimits = serializeLimits(limits)
    const H = checked(quote.H)
    if (!isPositiveInt64(quote.priceVersion)) {
      throw new Error('Quote priceVersion must be a positive int64')
    }

    const held = await heldCredits(tx, account.accountId)
    if (held + H > account.balance) {
      throw new BillingError('HUA_BILLING_INSUFFICIENT', 'Insufficient available credits')
    }

    const holdId = uuidv7(nowMs)
    const occurredAt = new Date(nowMs).toISOString()
    const expiresAt = new Date(nowMs + this.holdTtlMs)
    const expiresIso = expiresAt.toISOString()
    const storedRequest = holdRequestSchema.parse({
      entitlement_version: String(entitlementVersion),
      model: {
        model: model.model,
        provider: model.provider,
        task_kind: model.taskKind,
        ...(model.spec && { spec: model.spec }),
        ...(model.priceVersion !== undefined && { price_version: String(model.priceVersion) }),
      },
      limits: serializedLimits,
      price_version: String(quote.priceVersion),
      expires_at: expiresIso,
    })
    const storedRules = holdRulesSnapshotSchema.parse(quote.rules)
    const version = account.version + 1n
    if (version > MAX_INT64) {
      throw new Error('Billing account version overflow')
    }

    await tx.execute(sql`
      UPDATE billing.credit_balances SET version = ${String(version)}
      WHERE account_id = ${account.accountId}`)
    await tx.execute(sql`
      INSERT INTO billing.billing_holds
        (id, account_id, call_kind, call_id, amount, request, rules_snapshot, status, created_at, expires_at)
      VALUES (${holdId}, ${account.accountId}, ${ref.kind}, ${ref.id}, ${String(H)},
              ${JSON.stringify(storedRequest)}::jsonb, ${JSON.stringify(storedRules)}::jsonb,
              'held', ${occurredAt}, ${expiresIso})`)
    await this.services.enqueueEvent(tx, {
      type: 'billing.changed',
      event_id: uuidv7(nowMs),
      occurred_at: occurredAt,
      change: 'reserve',
      account_id: account.accountId,
      ref_id: ref.id,
      version: String(version),
    })

    return { holdId, H, priceVersion: quote.priceVersion, expiresAt }
  }
}
