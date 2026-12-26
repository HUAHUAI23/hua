/**
 * Daily audit of payments, orders, grants and account ledgers. All reads use a repeatable-read
 * snapshot without cross-schema SQL joins, provider trade queries run outside database locks, and
 * findings are persisted to append-only audit rows and alerted without ever overwriting balances.
 */
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { holdRulesSnapshotSchema } from '../billing/reserve.ts'
import { holdOutcomeSchema } from '../billing/settle.ts'
import { plan, type Order, type Plan } from '../contracts/commerce.ts'
import type { Usage } from '../contracts/ledger.ts'
import type { CloudDatabase } from '../db/client.ts'
import { periodGrantAt } from '../growth/entitlement.ts'
import { readClockTimestamp } from '../growth/periods.ts'
import type { PaymentSubject } from '../payments/checkout.ts'
import { PaymentGatewayError, type PaymentProvider, type TradeState } from '../payments/gateway.ts'
import { callPaymentMethod, type PaymentMethodReader, type PaymentMethods } from '../payments/methods.ts'
import { charge } from '../pricing/quote.ts'
import type {
  OperatorAlerts,
  ReconciliationAlertInput,
  ReconciliationFinding,
  ReconciliationSummary,
} from './alerts.ts'
import { OpsError } from './commands.ts'

const DAY_MS = 86_400_000
/** Waits past the 15-minute order TTL and 30-second withdrawal grace before auditing yesterday. */
export const DEFAULT_SETTLE_LAG_MS = 20 * 60_000
/** Default lease duration per claim; renewed automatically while trade queries remain active. */
export const DEFAULT_LEASE_MS = 120_000
const MIN_HEARTBEAT_MS = 25
const EXPIRY_GRACE_MS = 30_000
const MAX_BACKOFF_SECONDS = 300
/** Bounds initial history seeding on a legacy database without earlier reconciliation rows. */
const MAX_INITIAL_BACKFILL_DAYS = 30
const REPORT_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

type Reader = Pick<CloudDatabase, 'execute'>

export interface ProviderPaymentRef {
  readonly id: string
  readonly methodId: string
  readonly provider: PaymentProvider
  readonly tradeNo: string
}

export type ProviderTradeQuery = (payment: ProviderPaymentRef) => Promise<TradeState>

/**
 * Opens each payment's pinned channel configuration outside database transactions and queries its
 * trade, retrying with the latest readable credentials for the same merchant, app and environment
 * when the provider refuses the old keys.
 * @param db Database reader used to load sealed `payments.payment_methods` rows.
 * @param methods Configured payment channel manager.
 * @returns Per-payment trade query function.
 */
export function createMethodTradeQuery(
  db: PaymentMethodReader,
  methods: Pick<PaymentMethods, 'open' | 'replacement'>,
): ProviderTradeQuery {
  return payment => callPaymentMethod(db, methods, payment, (session, tradeNo) => session.query(tradeNo))
}

/**
 * Validates a `YYYY-MM-DD` UTC report date and computes its `[dayStart, dayEnd)` UTC interval.
 * @param reportDate UTC calendar date in `YYYY-MM-DD` format.
 * @returns Canonical date string and half-open UTC bounds.
 */
export function parseReportDate(reportDate: string): { reportDate: string; dayStart: Date; dayEnd: Date } {
  if (!REPORT_DATE_PATTERN.test(reportDate)) {
    throw new RangeError(`Invalid reconciliation report date: ${reportDate}`)
  }
  const dayStart = new Date(reportDate + 'T00:00:00.000Z')
  if (Number.isNaN(dayStart.getTime()) || dayStart.toISOString().slice(0, 10) !== reportDate) {
    throw new RangeError(`Invalid reconciliation report date: ${reportDate}`)
  }
  return { reportDate, dayStart, dayEnd: new Date(dayStart.getTime() + DAY_MS) }
}

/**
 * Computes the latest completed UTC calendar day ready for scheduled reconciliation at `at`.
 * @param at Reference server timestamp.
 * @param settleLagMs Delay after UTC midnight before the previous day becomes due.
 * @returns UTC calendar date (`YYYY-MM-DD`) ready for reconciliation.
 */
export function dueReconciliationDate(at: Date, settleLagMs = DEFAULT_SETTLE_LAG_MS): string {
  if (!Number.isSafeInteger(settleLagMs) || settleLagMs < 0) {
    throw new RangeError('settleLagMs must be a non-negative safe integer')
  }
  const shifted = new Date(at.getTime() - settleLagMs)
  const startOfShiftedDay = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate())
  return new Date(startOfShiftedDay - DAY_MS).toISOString().slice(0, 10)
}

function nextReportDate(reportDate: string): string {
  const { dayEnd } = parseReportDate(reportDate)
  return dayEnd.toISOString().slice(0, 10)
}

function clampStartDate(earliest: string, latest: string): string {
  const { dayStart: latestStart } = parseReportDate(latest)
  const floor = new Date(latestStart.getTime() - (MAX_INITIAL_BACKFILL_DAYS - 1) * DAY_MS).toISOString().slice(0, 10)
  return earliest < floor ? floor : earliest > latest ? latest : earliest
}

export interface ReconciliationReport {
  readonly runId: string
  readonly reportDate: string
  readonly checkedAt: string
  readonly summary: ReconciliationSummary
  readonly findings: readonly ReconciliationFinding[]
}

interface LeaseClock {
  /** Monotonic milliseconds elapsed on this worker. */
  now(): number
  /** Schedule one renewal and return its cancellation function. */
  schedule(delayMs: number, renew: () => Promise<void>): () => void
}

const systemLeaseClock: LeaseClock = {
  now: () => performance.now(),
  schedule(delayMs, renew) {
    const timer = setTimeout(renew, delayMs)
    timer.unref?.()
    return () => clearTimeout(timer)
  },
}

export interface ReconciliationOptions {
  /** Optional gateway checks share the ledger snapshot, including its reporting clock. */
  readonly auditGateway?: (tx: Reader, at: Date) => Promise<ReconciliationFinding[]>
  readonly leaseClock?: LeaseClock
  readonly maxAttempts: number
  readonly settleLagMs?: number
  readonly leaseMs?: number
  readonly queryTrade?: ProviderTradeQuery
  readonly alerts: Pick<OperatorAlerts, 'reconciliation' | 'reconciliationFailed'>
}

const storedTradeStateSchema = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('waiting'),
    exists: z.boolean(),
    providerState: z.string().optional(),
  }),
  z.object({
    state: z.literal('paid'),
    providerTradeId: z.string(),
    paidAmountMinor: z.string().regex(/^\d+$/),
    currency: z.literal('CNY'),
    paidAt: z.string().optional(),
    providerState: z.string(),
  }),
  z.object({
    state: z.literal('closed'),
    providerTradeId: z.string().optional(),
    providerState: z.string(),
  }),
])

const storedTradeProgressEntrySchema = z.object({
  paymentStatus: z.string(),
  trade: storedTradeStateSchema,
})

const storedTradeProgressSchema = z.record(z.string(), storedTradeProgressEntrySchema)

type StoredTradeState = z.infer<typeof storedTradeStateSchema>
type StoredTradeProgressEntry = z.infer<typeof storedTradeProgressEntrySchema>

function serializeTradeState(trade: TradeState): StoredTradeState {
  if (trade.state === 'paid') {
    return {
      state: 'paid',
      providerTradeId: trade.providerTradeId,
      paidAmountMinor: String(trade.paidAmountMinor),
      currency: trade.currency,
      ...(trade.paidAt !== undefined && { paidAt: trade.paidAt }),
      providerState: trade.providerState,
    }
  }
  return trade
}

function deserializeTradeState(stored: StoredTradeState): TradeState {
  switch (stored.state) {
    case 'paid':
      return {
        state: 'paid',
        providerTradeId: stored.providerTradeId,
        paidAmountMinor: BigInt(stored.paidAmountMinor),
        currency: stored.currency,
        ...(stored.paidAt !== undefined && { paidAt: stored.paidAt }),
        providerState: stored.providerState,
      }
    case 'closed':
      return {
        state: 'closed',
        ...(stored.providerTradeId !== undefined && { providerTradeId: stored.providerTradeId }),
        providerState: stored.providerState,
      }
    case 'waiting':
      return {
        state: 'waiting',
        exists: stored.exists,
        ...(stored.providerState !== undefined && { providerState: stored.providerState }),
      }
    default:
      return stored satisfies never
  }
}

function parseTradeProgress(raw: unknown): Map<string, StoredTradeProgressEntry> {
  const parsed = storedTradeProgressSchema.safeParse(raw)
  if (!parsed.success) return new Map()
  return new Map(Object.entries(parsed.data))
}

interface DayClaim extends Record<string, unknown> {
  report_date: string
  status: 'pending' | 'alert_pending'
  lease_token: string
  attempts: number
  last_run_id: string | null
  trade_progress: unknown
  expired_prior_lease: boolean
  prev_attempts: number
}

interface ActiveLeaseContext {
  readonly reportDate: string
  readonly leaseToken: string
  readonly restoredProgress: ReadonlyMap<string, StoredTradeProgressEntry>
  currentAt(): Date
}

interface PaymentRow extends Record<string, unknown> {
  id: string
  trade_no: string
  account_id: string
  subject_type: PaymentSubject
  subject_id: string
  method_id: string
  provider: PaymentProvider
  amount_minor: string
  currency: string
  status: string
  provider_trade_id: string | null
  paid_amount_minor: string | null
  expires_at: Date | string
  last_error_code: string | null
}

interface OrderRow extends Record<string, unknown> {
  id: string
  account_id: string
  product_id: string
  snapshot: unknown
  amount_minor: string
  status: Order['status']
  grant_status: Order['grant_status']
}

interface PeriodRow extends Record<string, unknown> {
  id: string
  account_id: string
  source: string
  source_id: string
  order_id: string | null
  starts_at: Date | string
  ends_at: Date | string
  snapshot: unknown
  granted_months: number
  grant_error_code: string | null
}

interface AddonRow extends Record<string, unknown> {
  id: string
  account_id: string
  source: string
  source_id: string
  order_id: string | null
  starts_at: Date | string
  ends_at: Date | string
  snapshot: unknown
}

interface GrantTxRow extends Record<string, unknown> {
  id: string
  account_id: string
  ref_kind: string
  ref_id: string
  month_index: number
  delta: string
  occurred_at: Date | string
}

interface BalanceMismatchRow extends Record<string, unknown> {
  account_id: string
  has_balance_row: boolean
  actual_balance: string
  expected_balance: string
}

interface OverdrawnHoldRow extends Record<string, unknown> {
  account_id: string
  has_balance_row: boolean
  balance: string
  held_amount: string
}

interface HoldMismatchRow extends Record<string, unknown> {
  hold_id: string
  account_id: string
  call_kind: 'llm' | 'media'
  call_id: string
  amount: string
  status: 'held' | 'settled' | 'released'
  rules_snapshot: unknown
  outcome: unknown
  transaction_id: string | null
  delta: string | null
}

interface SettledHoldRow extends Record<string, unknown> {
  hold_id: string
  account_id: string
  call_kind: 'llm' | 'media'
  call_id: string
  amount: string
  rules_snapshot: unknown
  outcome: unknown
  transaction_id: string
  delta: string
}

interface OrphanSettleRow extends Record<string, unknown> {
  transaction_id: string
  account_id: string
  call_kind: 'llm' | 'media'
  call_id: string
  delta: string
}

interface QuotaMismatchRow extends Record<string, unknown> {
  account_id: string
  month_start: string
  expected_credits: string
  actual_credits: string
}

interface Snapshot {
  readonly snapshotAt: Date
  readonly cutoff: Date
  readonly payments: Map<string, PaymentRow>
  readonly locatorPaymentsByOrderId: Map<string, PaymentRow>
  readonly mismatchPaymentIds: Set<string>
  readonly membershipOrders: Map<string, OrderRow>
  readonly topUpOrders: Map<string, OrderRow>
  readonly referenceMembershipOrders: Map<string, OrderRow>
  readonly referenceTopUpOrders: Map<string, OrderRow>
  readonly periods: Map<string, PeriodRow>
  readonly addons: Map<string, AddonRow>
  readonly grantTransactions: GrantTxRow[]
  readonly accountsChecked: number
  readonly ledgerFindings: ReconciliationFinding[]
}

const grantTxColumns = sql`id, account_id, ref_kind, ref_id, month_index, delta::text, occurred_at`

const paymentColumns = sql`id, trade_no, account_id, subject_type, subject_id, method_id, provider,
  amount_minor::text, currency, status, provider_trade_id, paid_amount_minor::text, expires_at, last_error_code`

const orderColumns = sql`id, account_id, product_id, snapshot, amount_minor::text, status, grant_status`

const periodColumns = sql`id, account_id, source, source_id, order_id, starts_at, ends_at, snapshot,
  granted_months, grant_error_code`

const addonColumns = sql`id, account_id, source, source_id, order_id, starts_at, ends_at, snapshot`

export class DailyReconciliation {
  readonly #settleLagMs: number
  readonly #leaseMs: number

  constructor(
    private readonly db: CloudDatabase,
    private readonly options: ReconciliationOptions,
  ) {
    if (!Number.isSafeInteger(options.maxAttempts) || options.maxAttempts < 1) {
      throw new RangeError('maxAttempts must be a positive safe integer')
    }
    const settleLagMs = options.settleLagMs ?? DEFAULT_SETTLE_LAG_MS
    if (!Number.isSafeInteger(settleLagMs) || settleLagMs < 0) {
      throw new RangeError('settleLagMs must be a non-negative safe integer')
    }
    const leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS
    if (!Number.isSafeInteger(leaseMs) || leaseMs < 1) {
      throw new RangeError('leaseMs must be a positive safe integer')
    }
    this.#settleLagMs = settleLagMs
    this.#leaseMs = leaseMs
  }

  /**
   * Claims and reconciles at most one due UTC day (including missed days after downtime or pending
   * discrepancy alerts). Multiple worker instances may call this concurrently.
   * @param now Server timestamp used to decide which days are due (defaults to PostgreSQL `clock_timestamp()`).
   * @returns `1` when a due day or pending alert was claimed, `0` when idle.
   */
  async advance(now?: Date): Promise<number> {
    const clock = this.options.leaseClock ?? systemLeaseClock
    const startedWallMs = clock.now()
    const baseAt = now ?? await readClockTimestamp(this.db)
    const currentAt = () => new Date(baseAt.getTime() + Math.max(0, Math.round(clock.now() - startedWallMs)))
    const latestDue = dueReconciliationDate(baseAt, this.#settleLagMs)
    await this.#seedDueDays(latestDue, baseAt)

    const [claim] = await this.db.execute<DayClaim>(sql`
      WITH due AS (
        SELECT report_date,
               attempts AS prev_attempts,
               lease_token AS prev_lease_token
        FROM ops.reconciliation_days
        WHERE status IN ('pending', 'alert_pending') AND retry_at <= ${baseAt.toISOString()}
          AND (lease_until IS NULL OR lease_until <= ${baseAt.toISOString()})
        ORDER BY retry_at, report_date LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      UPDATE ops.reconciliation_days AS d
      SET lease_token = ${uuidv7()},
          lease_until = ${baseAt.toISOString()}::timestamptz + ${this.#leaseMs} * interval '1 millisecond',
          attempts = CASE WHEN d.status = 'pending' THEN d.attempts + 1 ELSE d.attempts END,
          last_error_code = CASE
            WHEN d.status = 'pending' AND due.prev_lease_token IS NOT NULL
            THEN coalesce(d.last_error_code, 'HUA_RECONCILIATION_LEASE_EXPIRED')
            ELSE d.last_error_code
          END,
          updated_at = now()
      FROM due WHERE d.report_date = due.report_date
      RETURNING to_char(d.report_date, 'YYYY-MM-DD') AS report_date,
                d.status,
                d.lease_token,
                d.attempts,
                d.last_run_id,
                d.trade_progress,
                due.prev_lease_token IS NOT NULL AS expired_prior_lease,
                due.prev_attempts`)
    if (!claim) return 0

    if (claim.status === 'alert_pending') {
      await this.#deliverPendingAlert(claim, currentAt())
      return 1
    }

    if (claim.expired_prior_lease && claim.prev_attempts >= this.options.maxAttempts) {
      await this.options.alerts.reconciliationFailed(
        claim.report_date,
        'HUA_RECONCILIATION_LEASE_EXPIRED',
        claim.prev_attempts,
      )
    }

    const stopHeartbeat = this.#startLeaseHeartbeat(claim.report_date, claim.lease_token, currentAt)
    try {
      const evaluated = await this.#evaluate(claim.report_date, now, {
        reportDate: claim.report_date,
        leaseToken: claim.lease_token,
        restoredProgress: parseTradeProgress(claim.trade_progress),
        currentAt,
      })
      if (!evaluated) return 1

      const commitAt = currentAt()
      const runId = uuidv7(commitAt.getTime())
      const checkedAt = evaluated.checkedAt.toISOString()
      const hasFindings = evaluated.findings.length > 0
      const committed = await this.db.transaction(async tx => {
        const current = await tx.execute(sql`
          SELECT report_date FROM ops.reconciliation_days
          WHERE report_date = ${claim.report_date}::date AND status = 'pending'
            AND lease_token = ${claim.lease_token} AND lease_until > ${commitAt.toISOString()}::timestamptz
          FOR UPDATE`)
        if (!current.length) return false
        await tx.execute(sql`
          INSERT INTO ops.reconciliation_runs (id, report_date, source, checked_at, summary, findings)
          VALUES (${runId}, ${claim.report_date}::date, 'scheduler', ${checkedAt},
                  ${JSON.stringify(evaluated.summary)}::jsonb, ${JSON.stringify(evaluated.findings)}::jsonb)`)
        if (hasFindings) {
          await tx.execute(sql`
            UPDATE ops.reconciliation_days
            SET status = 'alert_pending', last_run_id = ${runId}, trade_progress = '{}'::jsonb,
                lease_until = ${commitAt.toISOString()}::timestamptz + ${this.#leaseMs} * interval '1 millisecond',
                last_error_code = 'HUA_RECONCILIATION_MISMATCH', updated_at = now()
            WHERE report_date = ${claim.report_date}::date AND lease_token = ${claim.lease_token}`)
        } else {
          await tx.execute(sql`
            UPDATE ops.reconciliation_days
            SET status = 'clean', last_run_id = ${runId}, trade_progress = '{}'::jsonb,
                lease_token = NULL, lease_until = NULL,
                last_error_code = NULL, updated_at = now()
            WHERE report_date = ${claim.report_date}::date AND lease_token = ${claim.lease_token}`)
        }
        return true
      })
      if (committed && hasFindings) {
        await this.#sendDiscrepancyAlert(claim, {
          runId,
          reportDate: claim.report_date,
          summary: evaluated.summary,
          findings: evaluated.findings,
        }, currentAt())
      }
    } catch (error) {
      const failAt = currentAt()
      const code = errorCode(error)
      const wait = backoffSeconds(claim.attempts)
      const released = await this.db.execute(sql`
        UPDATE ops.reconciliation_days
        SET lease_token = NULL, lease_until = NULL, last_error_code = ${code},
            retry_at = ${failAt.toISOString()}::timestamptz + ${wait}::integer * interval '1 second',
            updated_at = now()
        WHERE report_date = ${claim.report_date}::date AND status = 'pending' AND lease_token = ${claim.lease_token}
        RETURNING report_date`)
      if (released.length && claim.attempts >= this.options.maxAttempts) {
        await this.options.alerts.reconciliationFailed(claim.report_date, code, claim.attempts)
      }
    } finally {
      await stopHeartbeat()
    }
    return 1
  }

  /**
   * Runs an immediate audit for `reportDate`, appends an immutable `ops.reconciliation_runs` record,
   * and sends a discrepancy alert when findings exist. Never modifies balances, orders, or payments.
   * @param reportDate UTC calendar date (`YYYY-MM-DD`) to audit.
   * @param now Optional reference timestamp overriding PostgreSQL `clock_timestamp()`.
   * @returns Persisted reconciliation report.
   */
  async reconcile(reportDate: string, now?: Date): Promise<ReconciliationReport> {
    parseReportDate(reportDate)
    const evaluated = await this.#evaluate(reportDate, now)
    if (!evaluated) throw new Error('Manual reconciliation unexpectedly lost lease context')
    const runId = uuidv7(evaluated.checkedAt.getTime())
    const checkedAt = evaluated.checkedAt.toISOString()
    await this.db.execute(sql`
      INSERT INTO ops.reconciliation_runs (id, report_date, source, checked_at, summary, findings)
      VALUES (${runId}, ${reportDate}::date, 'manual', ${checkedAt},
              ${JSON.stringify(evaluated.summary)}::jsonb, ${JSON.stringify(evaluated.findings)}::jsonb)`)
    if (evaluated.findings.length > 0) {
      await this.options.alerts.reconciliation({
        runId,
        reportDate,
        summary: evaluated.summary,
        findings: evaluated.findings,
      })
    }
    return { runId, reportDate, checkedAt, summary: evaluated.summary, findings: evaluated.findings }
  }

  async #deliverPendingAlert(claim: DayClaim, at: Date): Promise<void> {
    if (!claim.last_run_id) return
    const [run] = await this.db.execute<{
      id: string
      summary: ReconciliationSummary
      findings: ReconciliationFinding[]
    }>(sql`
      SELECT id, summary, findings FROM ops.reconciliation_runs WHERE id = ${claim.last_run_id}`)
    if (!run) return
    await this.#sendDiscrepancyAlert(claim, {
      runId: run.id,
      reportDate: claim.report_date,
      summary: run.summary,
      findings: run.findings,
    }, at)
  }

  async #sendDiscrepancyAlert(claim: DayClaim, input: ReconciliationAlertInput, at: Date): Promise<void> {
    try {
      await this.options.alerts.reconciliation(input)
    } catch {
      const wait = backoffSeconds(Math.max(1, claim.attempts))
      await this.db.execute(sql`
        UPDATE ops.reconciliation_days
        SET lease_token = NULL, lease_until = NULL,
            retry_at = ${at.toISOString()}::timestamptz + ${wait}::integer * interval '1 second',
            updated_at = now()
        WHERE report_date = ${claim.report_date}::date AND status = 'alert_pending'
          AND lease_token = ${claim.lease_token}`)
      return
    }
    await this.db.execute(sql`
      UPDATE ops.reconciliation_days
      SET status = 'discrepancy', lease_token = NULL, lease_until = NULL, updated_at = now()
      WHERE report_date = ${claim.report_date}::date AND status = 'alert_pending'
        AND lease_token = ${claim.lease_token}`)
  }

  async #seedDueDays(latestDue: string, at: Date): Promise<void> {
    const [row] = await this.db.execute<{ last_date: string | null }>(sql`
      SELECT to_char(max(report_date), 'YYYY-MM-DD') AS last_date FROM ops.reconciliation_days`)
    let cursor: string
    if (row?.last_date) {
      if (row.last_date >= latestDue) return
      cursor = nextReportDate(row.last_date)
    } else {
      const earliest = await this.#earliestActivityDate()
      cursor = earliest ? clampStartDate(earliest, latestDue) : latestDue
    }
    const dates: string[] = []
    while (cursor <= latestDue) {
      dates.push(cursor)
      cursor = nextReportDate(cursor)
    }
    if (!dates.length) return
    for (const date of dates) {
      await this.db.execute(sql`
        INSERT INTO ops.reconciliation_days (report_date, retry_at)
        VALUES (${date}::date, ${at.toISOString()}::timestamptz)
        ON CONFLICT (report_date) DO NOTHING`)
    }
  }

  /** Queries each domain schema separately to avoid cross-schema joins. */
  async #earliestActivityDate(): Promise<string | null> {
    const queries = [
      sql`SELECT to_char(min(created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS d FROM payments.payments`,
      sql`SELECT to_char(min(created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS d FROM growth.membership_orders`,
      sql`SELECT to_char(min(created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS d FROM billing.billing_top_ups`,
      sql`SELECT to_char(min(occurred_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS d FROM billing.billing_transactions`,
    ]
    let earliest: string | null = null
    for (const query of queries) {
      const [row] = await this.db.execute<{ d: string | null }>(query)
      if (row?.d && (!earliest || row.d < earliest)) earliest = row.d
    }
    return earliest
  }

  #startLeaseHeartbeat(reportDate: string, leaseToken: string, currentAt: () => Date): () => Promise<void> {
    const intervalMs = Math.max(MIN_HEARTBEAT_MS, Math.floor(this.#leaseMs / 3))
    let stopped = false
    let cancel: (() => void) | undefined
    let inFlight: Promise<void> | null = null

    const schedule = () => {
      if (stopped) return
      cancel = (this.options.leaseClock ?? systemLeaseClock).schedule(intervalMs, async () => {
        if (stopped) return
        inFlight = this.#renewLease(reportDate, leaseToken, currentAt())
          .then(stillOwned => {
            if (!stillOwned) stopped = true
          }, () => {
            // Transient connection blips are retried by the next checkpoint or commit check.
          })
          .finally(() => {
            inFlight = null
            if (!stopped) schedule()
          })
        await inFlight
      })
    }
    schedule()

    return async () => {
      stopped = true
      cancel?.()
      if (inFlight) await inFlight
    }
  }

  async #renewLease(reportDate: string, leaseToken: string, at: Date): Promise<boolean> {
    const renewed = await this.db.execute(sql`
      UPDATE ops.reconciliation_days
      SET lease_until = greatest(
            lease_until,
            ${at.toISOString()}::timestamptz + ${this.#leaseMs} * interval '1 millisecond'
          ),
          updated_at = now()
      WHERE report_date = ${reportDate}::date
        AND status = 'pending'
        AND lease_token = ${leaseToken}
        AND lease_until > ${at.toISOString()}::timestamptz
      RETURNING report_date`)
    return renewed.length > 0
  }

  async #recordTradeProgress(
    context: ActiveLeaseContext,
    paymentId: string,
    paymentStatus: string,
    trade: TradeState,
  ): Promise<boolean> {
    const at = context.currentAt()
    const entry = JSON.stringify({ paymentStatus, trade: serializeTradeState(trade) })
    const [saved] = await this.db.execute<{ still_owned: boolean }>(sql`
      UPDATE ops.reconciliation_days
      SET trade_progress = CASE
            WHEN lease_token = ${context.leaseToken} OR NOT (trade_progress ? ${paymentId})
            THEN jsonb_set(trade_progress, ARRAY[${paymentId}], ${entry}::jsonb, true)
            ELSE trade_progress
          END,
          lease_until = CASE
            WHEN lease_token = ${context.leaseToken} AND lease_until > ${at.toISOString()}::timestamptz
            THEN greatest(
              lease_until,
              ${at.toISOString()}::timestamptz + ${this.#leaseMs} * interval '1 millisecond'
            )
            ELSE lease_until
          END,
          updated_at = now()
      WHERE report_date = ${context.reportDate}::date AND status = 'pending'
      RETURNING (lease_token = ${context.leaseToken} AND lease_until > ${at.toISOString()}::timestamptz) AS still_owned`)
    return Boolean(saved?.still_owned)
  }

  async #evaluate(
    reportDate: string,
    now?: Date,
    leaseContext?: ActiveLeaseContext,
  ): Promise<{
    checkedAt: Date
    summary: ReconciliationSummary
    findings: ReconciliationFinding[]
  } | null> {
    const { dayStart, dayEnd } = parseReportDate(reportDate)
    const snapshot = await this.#readSnapshot(dayStart, dayEnd, now)
    const checkedAt = now ?? snapshot.snapshotAt

    const providerTrades = new Map<string, TradeState>()
    const queryTrade = this.#memoizedTradeQuery()
    if (queryTrade) {
      for (const payment of snapshot.payments.values()) {
        const cached = leaseContext?.restoredProgress.get(payment.id)
        if (cached && (cached.trade.state !== 'waiting' || cached.paymentStatus === payment.status)) {
          const restored = deserializeTradeState(cached.trade)
          providerTrades.set(payment.id, restored)
          if ((payment.status === 'creating' || payment.status === 'pending') && restored.state !== 'waiting') {
            await this.#refreshSettledPayment(snapshot, payment.id)
          }
          continue
        }

        const trade = await queryTrade({
          id: payment.id,
          methodId: payment.method_id,
          provider: payment.provider,
          tradeNo: payment.trade_no,
        })
        providerTrades.set(payment.id, trade)
        if ((payment.status === 'creating' || payment.status === 'pending') && trade.state !== 'waiting') {
          await this.#refreshSettledPayment(snapshot, payment.id)
        }
        if (leaseContext) {
          const stillOwned = await this.#recordTradeProgress(leaseContext, payment.id, payment.status, trade)
          if (!stillOwned) return null
        }
      }
    }

    const paymentFindings = checkPayments(snapshot, providerTrades)
    const grantFindings = checkGrants(snapshot)
    const ledgerFindings = snapshot.ledgerFindings
    const findings = [...paymentFindings, ...grantFindings, ...ledgerFindings]
    const summary: ReconciliationSummary = {
      payments_checked: snapshot.payments.size,
      orders_checked: snapshot.membershipOrders.size + snapshot.topUpOrders.size,
      grants_checked: snapshot.periods.size + snapshot.addons.size + snapshot.grantTransactions.length,
      accounts_checked: snapshot.accountsChecked,
      payment_discrepancies: paymentFindings.length,
      grant_discrepancies: grantFindings.length,
      ledger_discrepancies: ledgerFindings.length,
    }
    return { checkedAt, summary, findings }
  }

  #memoizedTradeQuery(): ProviderTradeQuery | undefined {
    const { queryTrade } = this.options
    if (!queryTrade) return undefined
    // Avoid re-opening or querying the same trade twice within one pass.
    const cache = new Map<string, Promise<TradeState>>()
    return payment => {
      const existing = cache.get(payment.id)
      if (existing) return existing
      const pending = queryTrade(payment)
      cache.set(payment.id, pending)
      return pending
    }
  }

  /** Re-reads an in-flight payment that completed while its provider query was running outside locks. */
  async #refreshSettledPayment(snapshot: Snapshot, paymentId: string): Promise<void> {
    await this.db.transaction(async tx => {
      const [fresh] = await tx.execute<PaymentRow>(sql`
        SELECT ${paymentColumns} FROM payments.payments WHERE id = ${paymentId}`)
      if (!fresh || fresh.status === 'creating' || fresh.status === 'pending') return
      snapshot.payments.set(fresh.id, fresh)
      if (fresh.subject_type === 'membership_order') {
        const [order] = await tx.execute<OrderRow>(sql`
          SELECT ${orderColumns} FROM growth.membership_orders WHERE id = ${fresh.subject_id}`)
        if (order) snapshot.membershipOrders.set(order.id, order)
        const periods = await tx.execute<PeriodRow>(sql`
          SELECT ${periodColumns} FROM growth.membership_periods WHERE order_id = ${fresh.subject_id}`)
        for (const period of periods) {
          snapshot.periods.set(period.id, period)
          const txs = await tx.execute<GrantTxRow>(sql`
            SELECT ${grantTxColumns}
            FROM billing.billing_transactions
            WHERE type = 'grant' AND ref_kind = 'monthly' AND ref_id = ${period.id}`)
          for (const grantTx of txs) {
            const relevant = new Date(grantTx.occurred_at).getTime() <= snapshot.cutoff.getTime()
              || isMonthlyGrantDueBy(period, grantTx.month_index, snapshot.cutoff)
            if (relevant && !snapshot.grantTransactions.some(item => item.id === grantTx.id)) {
              snapshot.grantTransactions.push(grantTx)
            }
          }
        }
        const addons = await tx.execute<AddonRow>(sql`
          SELECT ${addonColumns} FROM growth.account_addons WHERE order_id = ${fresh.subject_id}`)
        for (const addon of addons) snapshot.addons.set(addon.id, addon)
      } else {
        const [order] = await tx.execute<OrderRow>(sql`
          SELECT ${orderColumns} FROM billing.billing_top_ups WHERE id = ${fresh.subject_id}`)
        if (order) snapshot.topUpOrders.set(order.id, order)
        const txs = await tx.execute<GrantTxRow>(sql`
          SELECT ${grantTxColumns}
          FROM billing.billing_transactions
          WHERE type = 'grant' AND ref_kind = 'top_up' AND ref_id = ${fresh.subject_id}`)
        for (const grantTx of txs) {
          if (!snapshot.grantTransactions.some(item => item.id === grantTx.id)) {
            snapshot.grantTransactions.push(grantTx)
          }
        }
      }
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
  }

  async #readSnapshot(dayStart: Date, dayEnd: Date, now?: Date): Promise<Snapshot> {
    const startIso = dayStart.toISOString()
    const endIso = dayEnd.toISOString()
    return this.db.transaction(async tx => {
      const snapshotAt = now ?? await readSnapshotCeilingClock(tx)
      const cutoff = snapshotAt < dayEnd ? snapshotAt : dayEnd
      const cutoffIso = cutoff.toISOString()

      // 1. Payments schema reads.
      const payments = new Map<string, PaymentRow>()
      const activePayments = await tx.execute<PaymentRow>(sql`
        SELECT ${paymentColumns} FROM payments.payments
        WHERE (created_at >= ${startIso} AND created_at < ${endIso})
           OR (updated_at >= ${startIso} AND updated_at < ${endIso})
           OR (paid_at >= ${startIso} AND paid_at < ${endIso})
           OR (closed_at >= ${startIso} AND closed_at < ${endIso})
        ORDER BY created_at, id`)
      for (const row of activePayments) payments.set(row.id, row)

      const dayMismatches = await tx.execute<{ payment_id: string }>(sql`
        SELECT DISTINCT payment_id FROM payments.payment_events
        WHERE kind = 'mismatch' AND occurred_at >= ${startIso} AND occurred_at < ${endIso}`)
      const missingMismatchPaymentIds = dayMismatches
        .map(row => row.payment_id)
        .filter(id => !payments.has(id))
      if (missingMismatchPaymentIds.length) {
        const extra = await tx.execute<PaymentRow>(sql`
          SELECT ${paymentColumns} FROM payments.payments WHERE id IN ${missingMismatchPaymentIds}`)
        for (const row of extra) payments.set(row.id, row)
      }

      // 2. Growth schema reads (orders, periods, add-ons).
      const membershipOrders = new Map<string, OrderRow>()
      const dayMembershipOrders = await tx.execute<OrderRow>(sql`
        SELECT ${orderColumns} FROM growth.membership_orders
        WHERE created_at >= ${startIso} AND created_at < ${endIso}`)
      for (const row of dayMembershipOrders) membershipOrders.set(row.id, row)

      // 3. Billing schema reads (top-up orders).
      const topUpOrders = new Map<string, OrderRow>()
      const dayTopUpOrders = await tx.execute<OrderRow>(sql`
        SELECT ${orderColumns} FROM billing.billing_top_ups
        WHERE created_at >= ${startIso} AND created_at < ${endIso}`)
      for (const row of dayTopUpOrders) topUpOrders.set(row.id, row)

      // Ensure payments for orders created today are loaded even if timestamps straddled the boundary.
      const orderIdsMissingPayment = [
        ...[...membershipOrders.keys()],
        ...[...topUpOrders.keys()],
      ].filter(orderId => ![...payments.values()].some(payment => payment.subject_id === orderId))
      if (orderIdsMissingPayment.length) {
        const linkedPayments = await tx.execute<PaymentRow>(sql`
          SELECT ${paymentColumns} FROM payments.payments WHERE subject_id IN ${orderIdsMissingPayment}`)
        for (const row of linkedPayments) payments.set(row.id, row)
      }

      const paymentIds = [...payments.keys()]
      const mismatchPaymentIds = new Set<string>()
      if (paymentIds.length) {
        const mismatches = await tx.execute<{ payment_id: string }>(sql`
          SELECT DISTINCT payment_id FROM payments.payment_events
          WHERE kind = 'mismatch' AND payment_id IN ${paymentIds}`)
        for (const row of mismatches) mismatchPaymentIds.add(row.payment_id)
      }

      // Load orders referenced by active payments.
      const neededMembershipOrderIds = [...payments.values()]
        .filter(row => row.subject_type === 'membership_order' && !membershipOrders.has(row.subject_id))
        .map(row => row.subject_id)
      if (neededMembershipOrderIds.length) {
        const rows = await tx.execute<OrderRow>(sql`
          SELECT ${orderColumns} FROM growth.membership_orders WHERE id IN ${neededMembershipOrderIds}`)
        for (const row of rows) membershipOrders.set(row.id, row)
      }

      const neededTopUpIds = [...payments.values()]
        .filter(row => row.subject_type === 'credit_top_up' && !topUpOrders.has(row.subject_id))
        .map(row => row.subject_id)
      if (neededTopUpIds.length) {
        const rows = await tx.execute<OrderRow>(sql`
          SELECT ${orderColumns} FROM billing.billing_top_ups WHERE id IN ${neededTopUpIds}`)
        for (const row of rows) topUpOrders.set(row.id, row)
      }

      // Load membership periods and space add-ons up to cutoff or linked to checked orders.
      const checkedMembershipOrderIds = [...membershipOrders.keys()]
      const periods = new Map<string, PeriodRow>()
      const duePeriods = await tx.execute<PeriodRow>(sql`
        SELECT ${periodColumns} FROM growth.membership_periods
        WHERE starts_at <= ${cutoffIso}
        ${checkedMembershipOrderIds.length ? sql`OR order_id IN ${checkedMembershipOrderIds}` : sql``}`)
      for (const row of duePeriods) periods.set(row.id, row)

      const addons = new Map<string, AddonRow>()
      const dueAddons = await tx.execute<AddonRow>(sql`
        SELECT ${addonColumns} FROM growth.account_addons
        WHERE starts_at <= ${cutoffIso}
        ${checkedMembershipOrderIds.length ? sql`OR order_id IN ${checkedMembershipOrderIds}` : sql``}`)
      for (const row of dueAddons) addons.set(row.id, row)

      // Load grant transactions up to cutoff, plus post-cutoff settlements/catch-ups of checked orders and due months.
      const grantRefIds = [...topUpOrders.keys(), ...periods.keys()]
      const rawGrantTransactions = await tx.execute<GrantTxRow>(sql`
        SELECT ${grantTxColumns}
        FROM billing.billing_transactions
        WHERE type = 'grant' AND (occurred_at <= ${cutoffIso}
          ${grantRefIds.length ? sql`OR ref_id IN ${grantRefIds}` : sql``})
        ORDER BY occurred_at, id`)
      const grantTransactions = [...rawGrantTransactions].filter(grantTx => {
        if (new Date(grantTx.occurred_at).getTime() <= cutoff.getTime()) return true
        if (grantTx.ref_kind === 'top_up') return topUpOrders.has(grantTx.ref_id)
        if (grantTx.ref_kind === 'monthly') {
          const period = periods.get(grantTx.ref_id)
          return period !== undefined && isMonthlyGrantDueBy(period, grantTx.month_index, cutoff)
        }
        return false
      })

      // Load historical orders/periods referenced only by grants without adding their old payments to provider checks.
      const referenceMembershipOrders = new Map<string, OrderRow>()
      const uncachedOrderSourceIds = [...new Set([
        ...[...periods.values()].flatMap(row => row.source === 'order' ? [row.source_id] : row.order_id ? [row.order_id] : []),
        ...[...addons.values()].flatMap(row => row.source === 'order' ? [row.source_id] : row.order_id ? [row.order_id] : []),
      ])].filter(id => !membershipOrders.has(id))
      if (uncachedOrderSourceIds.length) {
        const rows = await tx.execute<OrderRow>(sql`
          SELECT ${orderColumns} FROM growth.membership_orders WHERE id IN ${uncachedOrderSourceIds}`)
        for (const row of rows) referenceMembershipOrders.set(row.id, row)
      }

      const referenceTopUpOrders = new Map<string, OrderRow>()
      const uncachedTopUpGrantIds = [...new Set(
        grantTransactions
          .filter(row => row.ref_kind === 'top_up' && !topUpOrders.has(row.ref_id))
          .map(row => row.ref_id),
      )]
      if (uncachedTopUpGrantIds.length) {
        const rows = await tx.execute<OrderRow>(sql`
          SELECT ${orderColumns} FROM billing.billing_top_ups WHERE id IN ${uncachedTopUpGrantIds}`)
        for (const row of rows) referenceTopUpOrders.set(row.id, row)
      }

      const uncachedMonthlyPeriodIds = [...new Set(
        grantTransactions
          .filter(row => row.ref_kind === 'monthly' && !periods.has(row.ref_id))
          .map(row => row.ref_id),
      )]
      if (uncachedMonthlyPeriodIds.length) {
        const rows = await tx.execute<PeriodRow>(sql`
          SELECT ${periodColumns} FROM growth.membership_periods WHERE id IN ${uncachedMonthlyPeriodIds}`)
        for (const row of rows) periods.set(row.id, row)
        const extraPeriodOrderIds = rows
          .flatMap(row => row.source === 'order' ? [row.source_id] : row.order_id ? [row.order_id] : [])
          .filter(id => !membershipOrders.has(id) && !referenceMembershipOrders.has(id))
        if (extraPeriodOrderIds.length) {
          const orderRows = await tx.execute<OrderRow>(sql`
            SELECT ${orderColumns} FROM growth.membership_orders WHERE id IN ${extraPeriodOrderIds}`)
          for (const row of orderRows) referenceMembershipOrders.set(row.id, row)
        }
      }

      // 4. Load historical payments strictly as grant finding locators (`trade_no`, `payment_id`), not provider query targets.
      const locatorPaymentsByOrderId = new Map<string, PaymentRow>()
      for (const payment of payments.values()) locatorPaymentsByOrderId.set(payment.subject_id, payment)
      const referenceOrderIds = [
        ...[...referenceMembershipOrders.keys()],
        ...[...referenceTopUpOrders.keys()],
      ].filter(orderId => !locatorPaymentsByOrderId.has(orderId))
      if (referenceOrderIds.length) {
        const extraPayments = await tx.execute<PaymentRow>(sql`
          SELECT ${paymentColumns} FROM payments.payments WHERE subject_id IN ${referenceOrderIds}`)
        for (const row of extraPayments) locatorPaymentsByOrderId.set(row.subject_id, row)
      }

      // 5. Same-schema `billing` account ledger verification.
      const { accountsChecked, ledgerFindings } = await readLedgerAudit(tx, startIso, endIso)
      if (this.options.auditGateway) {
        for (const finding of await this.options.auditGateway(tx, snapshotAt)) ledgerFindings.push(finding)
      }

      return {
        snapshotAt,
        cutoff,
        payments,
        locatorPaymentsByOrderId,
        mismatchPaymentIds,
        membershipOrders,
        topUpOrders,
        referenceMembershipOrders,
        referenceTopUpOrders,
        periods,
        addons,
        grantTransactions,
        accountsChecked,
        ledgerFindings,
      }
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
  }
}

async function readLedgerAudit(
  tx: Reader,
  startIso: string,
  endIso: string,
): Promise<{ accountsChecked: number; ledgerFindings: ReconciliationFinding[] }> {
  const findings: ReconciliationFinding[] = []
  const [countRow] = await tx.execute<{ total: number }>(sql`
    SELECT count(*)::int AS total FROM (
      SELECT account_id FROM billing.credit_balances
      UNION
      SELECT account_id FROM billing.billing_transactions
      UNION
      SELECT account_id FROM billing.billing_holds
    ) accounts`)
  const accountsChecked = countRow?.total ?? 0

  const missingBalanceAccounts = new Set<string>()
  const balanceRows = await tx.execute<BalanceMismatchRow>(sql`
    WITH tx_totals AS (
      SELECT account_id, coalesce(sum(delta), 0)::bigint AS net_delta
      FROM billing.billing_transactions
      GROUP BY account_id
    )
    SELECT coalesce(cb.account_id, tx.account_id) AS account_id,
           cb.account_id IS NOT NULL AS has_balance_row,
           coalesce(cb.balance, 0)::text AS actual_balance,
           coalesce(tx.net_delta, 0)::text AS expected_balance
    FROM billing.credit_balances cb
    FULL OUTER JOIN tx_totals tx ON tx.account_id = cb.account_id
    WHERE cb.account_id IS NULL OR coalesce(cb.balance, 0) <> coalesce(tx.net_delta, 0)
    ORDER BY account_id`)
  for (const row of balanceRows) {
    if (!row.has_balance_row) {
      missingBalanceAccounts.add(row.account_id)
      findings.push({
        category: 'ledger',
        code: 'missing_balance_row',
        account_id: row.account_id,
        expected: row.expected_balance,
        actual: 'missing',
      })
    } else {
      findings.push({
        category: 'ledger',
        code: 'balance_mismatch',
        account_id: row.account_id,
        expected: row.expected_balance,
        actual: row.actual_balance,
      })
    }
  }

  const overdrawnRows = await tx.execute<OverdrawnHoldRow>(sql`
    WITH open_holds AS (
      SELECT account_id, sum(amount)::bigint AS held_amount
      FROM billing.billing_holds
      WHERE status = 'held'
      GROUP BY account_id
    )
    SELECT h.account_id,
           cb.account_id IS NOT NULL AS has_balance_row,
           coalesce(cb.balance, 0)::text AS balance,
           h.held_amount::text AS held_amount
    FROM open_holds h
    LEFT JOIN billing.credit_balances cb ON cb.account_id = h.account_id
    WHERE cb.account_id IS NULL OR h.held_amount > cb.balance
    ORDER BY h.account_id`)
  for (const row of overdrawnRows) {
    if (!row.has_balance_row && !missingBalanceAccounts.has(row.account_id)) {
      missingBalanceAccounts.add(row.account_id)
      findings.push({
        category: 'ledger',
        code: 'missing_balance_row',
        account_id: row.account_id,
        expected: '0',
        actual: 'missing',
      })
    }
    if (BigInt(row.held_amount) > BigInt(row.balance)) {
      findings.push({
        category: 'ledger',
        code: 'hold_exceeds_balance',
        account_id: row.account_id,
        expected: row.balance,
        actual: row.held_amount,
      })
    }
  }

  const flaggedHolds = new Set<string>()
  const holdRows = await tx.execute<HoldMismatchRow>(sql`
    SELECT h.id AS hold_id, h.account_id, h.call_kind, h.call_id, h.amount::text,
           h.status, h.rules_snapshot, h.outcome,
           t.id AS transaction_id, t.delta::text
    FROM billing.billing_holds h
    LEFT JOIN billing.billing_transactions t
      ON t.account_id = h.account_id AND t.type = 'settle' AND t.ref_kind = h.call_kind AND t.ref_id = h.call_id
    WHERE (h.status = 'settled' AND (t.id IS NULL OR -t.delta > h.amount))
       OR (h.status IN ('held', 'released') AND t.id IS NOT NULL)
    ORDER BY h.id`)
  for (const row of holdRows) {
    flaggedHolds.add(row.hold_id)
    findings.push({
      category: 'ledger',
      code: 'hold_settlement_mismatch',
      account_id: row.account_id,
      hold_id: row.hold_id,
      call_kind: row.call_kind,
      call_id: row.call_id,
      ...(row.transaction_id !== null && { transaction_id: row.transaction_id }),
      expected: row.status === 'settled' ? `<= ${row.amount}` : 'none',
      actual: row.delta === null ? 'missing' : String(-BigInt(row.delta)),
    })
  }

  // Verify settled hold charges against their frozen pricing rules snapshot.
  const settledHolds = await tx.execute<SettledHoldRow>(sql`
    SELECT h.id AS hold_id, h.account_id, h.call_kind, h.call_id, h.amount::text,
           h.rules_snapshot, h.outcome, t.id AS transaction_id, t.delta::text
    FROM billing.billing_holds h
    JOIN billing.billing_transactions t
      ON t.account_id = h.account_id AND t.type = 'settle' AND t.ref_kind = h.call_kind AND t.ref_id = h.call_id
    WHERE h.status = 'settled'
      AND ((h.closed_at >= ${startIso} AND h.closed_at < ${endIso})
           OR (t.occurred_at >= ${startIso} AND t.occurred_at < ${endIso}))
    ORDER BY h.id`)
  for (const row of settledHolds) {
    if (flaggedHolds.has(row.hold_id)) continue
    const expectedCharge = expectedHoldCharge(row.rules_snapshot, row.outcome)
    const actualCharge = -BigInt(row.delta)
    if (expectedCharge === null || expectedCharge !== actualCharge) {
      findings.push({
        category: 'ledger',
        code: 'hold_settlement_mismatch',
        account_id: row.account_id,
        hold_id: row.hold_id,
        call_kind: row.call_kind,
        call_id: row.call_id,
        transaction_id: row.transaction_id,
        expected: expectedCharge === null ? 'valid_outcome' : String(expectedCharge),
        actual: String(actualCharge),
      })
    }
  }

  const orphanSettles = await tx.execute<OrphanSettleRow>(sql`
    SELECT t.id AS transaction_id, t.account_id, t.ref_kind AS call_kind, t.ref_id AS call_id, t.delta::text
    FROM billing.billing_transactions t
    LEFT JOIN billing.billing_holds h
      ON h.account_id = t.account_id AND h.call_kind = t.ref_kind AND h.call_id = t.ref_id
    WHERE t.type = 'settle' AND h.id IS NULL
    ORDER BY t.id`)
  for (const row of orphanSettles) {
    findings.push({
      category: 'ledger',
      code: 'hold_settlement_mismatch',
      account_id: row.account_id,
      call_kind: row.call_kind,
      call_id: row.call_id,
      transaction_id: row.transaction_id,
      expected: 'settled_hold',
      actual: String(-BigInt(row.delta)),
    })
  }

  const quotaRows = await tx.execute<QuotaMismatchRow>(sql`
    WITH settled_months AS (
      SELECT h.account_id,
             to_char(h.created_at AT TIME ZONE 'UTC', 'YYYY-MM-01')::date AS month_start,
             sum(-t.delta)::bigint AS expected_credits
      FROM billing.billing_holds h
      JOIN billing.billing_transactions t
        ON t.account_id = h.account_id AND t.type = 'settle' AND t.ref_kind = h.call_kind AND t.ref_id = h.call_id
      WHERE h.status = 'settled'
      GROUP BY h.account_id, to_char(h.created_at AT TIME ZONE 'UTC', 'YYYY-MM-01')::date
    ),
    recorded_months AS (
      SELECT account_id, month_start, sum(credits)::bigint AS actual_credits
      FROM billing.account_quota_usage
      GROUP BY account_id, month_start
    )
    SELECT coalesce(s.account_id, r.account_id) AS account_id,
           to_char(coalesce(s.month_start, r.month_start), 'YYYY-MM-DD') AS month_start,
           coalesce(s.expected_credits, 0)::text AS expected_credits,
           coalesce(r.actual_credits, 0)::text AS actual_credits
    FROM settled_months s
    FULL OUTER JOIN recorded_months r
      ON r.account_id = s.account_id AND r.month_start = s.month_start
    WHERE coalesce(s.expected_credits, 0) <> coalesce(r.actual_credits, 0)
    ORDER BY account_id, month_start`)
  for (const row of quotaRows) {
    findings.push({
      category: 'ledger',
      code: 'quota_usage_mismatch',
      account_id: row.account_id,
      month_start: row.month_start,
      expected: row.expected_credits,
      actual: row.actual_credits,
    })
  }

  return { accountsChecked, ledgerFindings: findings }
}

function expectedHoldCharge(rulesSnapshot: unknown, outcome: unknown): bigint | null {
  const rules = holdRulesSnapshotSchema.safeParse(rulesSnapshot)
  const parsedOutcome = holdOutcomeSchema.safeParse(outcome)
  if (!rules.success || !parsedOutcome.success || !('usage' in parsedOutcome.data)) return null
  const usage: Usage = {}
  for (const { metric } of rules.data) {
    const raw = parsedOutcome.data.usage[metric]
    if (raw === undefined) return null
    usage[metric] = BigInt(raw)
  }
  return charge(rules.data, usage).H
}

function checkPayments(
  snapshot: Snapshot,
  providerTrades: ReadonlyMap<string, TradeState>,
): ReconciliationFinding[] {
  const findings: ReconciliationFinding[] = []
  const paymentsByOrderKey = new Map<string, PaymentRow>()

  for (const payment of snapshot.payments.values()) {
    paymentsByOrderKey.set(`${payment.subject_type}:${payment.subject_id}`, payment)
    const locator = {
      trade_no: payment.trade_no,
      payment_id: payment.id,
      order_id: payment.subject_id,
      account_id: payment.account_id,
    }

    const trade = providerTrades.get(payment.id)
    if (trade) {
      if (trade.state === 'paid') {
        if (payment.status === 'creating' || payment.status === 'pending') {
          findings.push({
            category: 'payment',
            code: 'provider_paid_unsettled',
            ...locator,
            expected: 'succeeded',
            actual: payment.status,
          })
        } else if (payment.status !== 'succeeded') {
          findings.push({
            category: 'payment',
            code: 'provider_paid_mismatch',
            ...locator,
            expected: 'succeeded',
            actual: payment.status,
          })
        } else if (
          String(trade.paidAmountMinor) !== payment.amount_minor
          || payment.paid_amount_minor !== payment.amount_minor
          || trade.currency !== payment.currency
        ) {
          findings.push({
            category: 'payment',
            code: 'provider_amount_mismatch',
            ...locator,
            expected: `${payment.amount_minor} ${payment.currency}`,
            actual: `${trade.paidAmountMinor} ${trade.currency}`,
          })
        } else if (payment.provider_trade_id !== trade.providerTradeId) {
          findings.push({
            category: 'payment',
            code: 'provider_state_mismatch',
            ...locator,
            expected: payment.provider_trade_id ?? 'missing',
            actual: trade.providerTradeId,
          })
        }
      } else if (trade.state === 'closed') {
        if (payment.status === 'succeeded') {
          findings.push({
            category: 'payment',
            code: 'provider_state_mismatch',
            ...locator,
            expected: 'paid',
            actual: 'closed',
          })
        } else if (payment.status === 'creating' || payment.status === 'pending') {
          findings.push({
            category: 'payment',
            code: 'provider_state_mismatch',
            ...locator,
            expected: 'closed',
            actual: payment.status,
          })
        }
      } else if (payment.status === 'succeeded') {
        findings.push({
          category: 'payment',
          code: 'provider_state_mismatch',
          ...locator,
          expected: 'paid',
          actual: 'waiting',
        })
      } else if (payment.status === 'closed' && trade.exists) {
        findings.push({
          category: 'payment',
          code: 'provider_state_mismatch',
          ...locator,
          expected: 'closed',
          actual: 'waiting',
        })
      }
    }

    if (snapshot.mismatchPaymentIds.has(payment.id) || payment.last_error_code === 'HUA_PAYMENT_MISMATCH') {
      findings.push({
        category: 'payment',
        code: 'payment_event_mismatch',
        ...locator,
        expected: 'matched',
        actual: 'HUA_PAYMENT_MISMATCH',
      })
    }

    if (
      (payment.status === 'creating' || payment.status === 'pending')
      && new Date(payment.expires_at).getTime() + EXPIRY_GRACE_MS <= snapshot.cutoff.getTime()
    ) {
      findings.push({
        category: 'payment',
        code: 'payment_open_expired',
        ...locator,
        expected: 'closed',
        actual: payment.status,
      })
    }

    const order = payment.subject_type === 'membership_order'
      ? snapshot.membershipOrders.get(payment.subject_id)
      : snapshot.topUpOrders.get(payment.subject_id)
    if (!order) {
      findings.push({
        category: 'payment',
        code: 'missing_order',
        ...locator,
        expected: payment.subject_type,
        actual: 'missing',
      })
      continue
    }

    if (order.account_id !== payment.account_id || order.amount_minor !== payment.amount_minor) {
      findings.push({
        category: 'payment',
        code: 'payment_order_mismatch',
        ...locator,
        expected: `${order.account_id}:${order.amount_minor}`,
        actual: `${payment.account_id}:${payment.amount_minor}`,
      })
    } else if (!paymentMatchesOrderStatus(payment.status, order.status)) {
      findings.push({
        category: 'payment',
        code: 'payment_order_mismatch',
        ...locator,
        expected: payment.status,
        actual: order.status,
      })
    }
  }

  for (const order of snapshot.membershipOrders.values()) {
    if (!paymentsByOrderKey.has(`membership_order:${order.id}`)) {
      findings.push({
        category: 'payment',
        code: 'missing_payment',
        order_id: order.id,
        account_id: order.account_id,
        expected: 'payment_row',
        actual: order.status,
      })
    }
  }

  for (const order of snapshot.topUpOrders.values()) {
    if (!paymentsByOrderKey.has(`credit_top_up:${order.id}`)) {
      findings.push({
        category: 'payment',
        code: 'missing_payment',
        order_id: order.id,
        account_id: order.account_id,
        expected: 'payment_row',
        actual: order.status,
      })
    }
  }

  return findings
}

function paymentMatchesOrderStatus(paymentStatus: string, orderStatus: Order['status']): boolean {
  if (paymentStatus === 'succeeded') return orderStatus === 'paid'
  if (paymentStatus === 'creating' || paymentStatus === 'pending') {
    return orderStatus === 'pending' || orderStatus === 'cancel_requested'
  }
  if (paymentStatus === 'closed' || paymentStatus === 'refunded' || paymentStatus === 'failed') {
    return orderStatus === 'cancelled' || orderStatus === 'closed'
  }
  return false
}

function appendMultiMap<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const bucket = map.get(key)
  if (bucket) bucket.push(value)
  else map.set(key, [value])
}

/**
 * Rounds PostgreSQL `clock_timestamp()` up to the millisecond ceiling so JS `Date` millisecond
 * precision never drops sub-millisecond rows already committed before the repeatable-read snapshot.
 */
async function readSnapshotCeilingClock(db: Reader): Promise<Date> {
  const [row] = await db.execute<{ now: Date | string }>(sql`
    SELECT date_trunc('milliseconds', clock_timestamp() + interval '999 microseconds') AS now`)
  if (!row) throw new Error('Failed to read database clock_timestamp()')
  const parsed = row.now instanceof Date ? new Date(row.now.getTime()) : new Date(row.now)
  if (Number.isNaN(parsed.getTime())) throw new Error('Invalid database timestamp')
  return parsed
}

function isMonthlyGrantDueBy(period: PeriodRow, monthIndex: number, cutoff: Date): boolean {
  const parsed = plan.safeParse(period.snapshot)
  if (!parsed.success || parsed.data.kind !== 'membership') return false
  if (BigInt(parsed.data.quotas.monthly_credits) <= 0n) return false
  const dueAt = periodGrantAt(new Date(period.starts_at), parsed.data.period_months, monthIndex)
  const endsAt = new Date(period.ends_at)
  return dueAt !== null && dueAt.getTime() < endsAt.getTime() && dueAt.getTime() <= cutoff.getTime()
}

function checkGrants(snapshot: Snapshot): ReconciliationFinding[] {
  const findings: ReconciliationFinding[] = []
  const paymentByOrderId = new Map<string, PaymentRow>(snapshot.locatorPaymentsByOrderId)
  for (const payment of snapshot.payments.values()) paymentByOrderId.set(payment.subject_id, payment)

  const findMembershipOrder = (orderId: string) =>
    snapshot.membershipOrders.get(orderId) ?? snapshot.referenceMembershipOrders.get(orderId)
  const findTopUpOrder = (orderId: string) =>
    snapshot.topUpOrders.get(orderId) ?? snapshot.referenceTopUpOrders.get(orderId)

  const periodsByOrderId = new Map<string, PeriodRow[]>()
  for (const period of snapshot.periods.values()) {
    const orderRef = period.source === 'order' ? period.source_id : period.order_id
    if (orderRef) appendMultiMap(periodsByOrderId, orderRef, period)
  }

  const addonsByOrderId = new Map<string, AddonRow[]>()
  for (const addon of snapshot.addons.values()) {
    const orderRef = addon.source === 'order' ? addon.source_id : addon.order_id
    if (orderRef) appendMultiMap(addonsByOrderId, orderRef, addon)
  }

  const topUpGrantsByOrderId = new Map<string, GrantTxRow[]>()
  const monthlyGrantsByKey = new Map<string, GrantTxRow[]>()
  for (const tx of snapshot.grantTransactions) {
    if (tx.ref_kind === 'top_up') appendMultiMap(topUpGrantsByOrderId, tx.ref_id, tx)
    else if (tx.ref_kind === 'monthly') appendMultiMap(monthlyGrantsByKey, `${tx.ref_id}:${tx.month_index}`, tx)
  }

  // 1. Verify order grant_status and ensure every paid order granted its rightful owner.
  const checkedOrders = [
    ...snapshot.membershipOrders.values(),
    ...snapshot.topUpOrders.values(),
  ]
  for (const order of checkedOrders) {
    const payment = paymentByOrderId.get(order.id)
    const locator = {
      ...(payment !== undefined && { trade_no: payment.trade_no, payment_id: payment.id }),
      order_id: order.id,
      account_id: order.account_id,
    }
    const parsedPlan = plan.safeParse(order.snapshot)

    if (order.status === 'paid') {
      if (order.grant_status !== 'granted') {
        findings.push({
          category: 'grant',
          code: 'order_grant_status_mismatch',
          ...locator,
          expected: 'granted',
          actual: order.grant_status,
        })
      }
      if (!parsedPlan.success) {
        findings.push({
          category: 'grant',
          code: 'grant_amount_mismatch',
          ...locator,
          expected: 'valid_plan_snapshot',
          actual: 'invalid_snapshot',
        })
        continue
      }
      checkPaidOrderGrantPresence(findings, locator, order, parsedPlan.data, {
        periodsByOrderId,
        addonsByOrderId,
        topUpGrantsByOrderId,
      })
    } else if (order.grant_status !== 'pending') {
      findings.push({
        category: 'grant',
        code: 'order_grant_status_mismatch',
        ...locator,
        expected: 'pending',
        actual: order.grant_status,
      })
    }
  }

  // 2. Verify each membership period row and all due monthly grants up to report cutoff.
  const seenOwnerPeriods = new Map<string, number>()
  for (const period of snapshot.periods.values()) {
    const orderRef = period.source === 'order' ? period.source_id : period.order_id
    const payment = orderRef ? paymentByOrderId.get(orderRef) : undefined
    const locator = {
      ...(payment !== undefined && { trade_no: payment.trade_no, payment_id: payment.id }),
      ...(orderRef !== null && { order_id: orderRef }),
      account_id: period.account_id,
      period_id: period.id,
    }
    if (orderRef !== null) {
      const order = findMembershipOrder(orderRef)
      if (!order) {
        findings.push({
          category: 'grant',
          code: 'orphan_grant',
          ...locator,
          order_id: orderRef,
          expected: 'paid_order',
          actual: 'missing_order',
        })
      } else if (order.status !== 'paid') {
        findings.push({
          category: 'grant',
          code: 'order_grant_unexpected',
          ...locator,
          order_id: order.id,
          expected: 'none',
          actual: order.status,
        })
      } else {
        const orderPlan = plan.safeParse(order.snapshot)
        if (orderPlan.success && orderPlan.data.kind !== 'membership') {
          findings.push({
            category: 'grant',
            code: 'order_grant_unexpected',
            ...locator,
            order_id: order.id,
            expected: orderPlan.data.kind,
            actual: 'membership_period',
          })
        } else if (period.account_id !== order.account_id) {
          findings.push({
            category: 'grant',
            code: 'grant_account_mismatch',
            ...locator,
            order_id: order.id,
            expected: order.account_id,
            actual: period.account_id,
          })
        } else {
          const seen = (seenOwnerPeriods.get(order.id) ?? 0) + 1
          seenOwnerPeriods.set(order.id, seen)
          const ownerPeriods = (periodsByOrderId.get(order.id) ?? []).filter(row => row.account_id === order.account_id)
          if (seen > 1) {
            findings.push({
              category: 'grant',
              code: 'grant_duplicate',
              ...locator,
              order_id: order.id,
              expected: '1',
              actual: String(ownerPeriods.length),
            })
          } else if (orderPlan.success) {
            const grantedPlan = plan.safeParse(period.snapshot)
            if (!grantedPlan.success || JSON.stringify(grantedPlan.data) !== JSON.stringify(orderPlan.data)) {
              findings.push({
                category: 'grant',
                code: 'grant_amount_mismatch',
                ...locator,
                order_id: order.id,
                expected: orderPlan.data.price_minor,
                actual: 'snapshot_mismatch',
              })
            }
          }
        }
      }
    }

    const parsed = plan.safeParse(period.snapshot)
    if (!parsed.success || parsed.data.kind !== 'membership') {
      findings.push({
        category: 'grant',
        code: 'grant_amount_mismatch',
        ...locator,
        expected: 'valid_membership_snapshot',
        actual: 'invalid_snapshot',
      })
      continue
    }

    const monthlyCredits = parsed.data.quotas.monthly_credits
    if (BigInt(monthlyCredits) <= 0n) continue
    const startsAt = new Date(period.starts_at)
    const endsAt = new Date(period.ends_at)
    for (let month = 1; month <= parsed.data.period_months; month++) {
      const dueAt = periodGrantAt(startsAt, parsed.data.period_months, month)
      if (!dueAt || dueAt.getTime() >= endsAt.getTime() || dueAt.getTime() > snapshot.cutoff.getTime()) break
      const ownerGrants = (monthlyGrantsByKey.get(`${period.id}:${month}`) ?? [])
        .filter(tx => tx.account_id === period.account_id)
      if (!ownerGrants.length) {
        findings.push({
          category: 'grant',
          code: 'monthly_grant_missing',
          ...locator,
          month_index: month,
          expected: monthlyCredits,
          actual: 'missing',
        })
      }
    }
  }

  // 3. Verify each space add-on row individually.
  const seenOwnerAddons = new Map<string, number>()
  for (const addon of snapshot.addons.values()) {
    const orderRef = addon.source === 'order' ? addon.source_id : addon.order_id
    const payment = orderRef ? paymentByOrderId.get(orderRef) : undefined
    const locator = {
      ...(payment !== undefined && { trade_no: payment.trade_no, payment_id: payment.id }),
      ...(orderRef !== null && { order_id: orderRef }),
      account_id: addon.account_id,
      addon_id: addon.id,
    }
    if (orderRef !== null) {
      const order = findMembershipOrder(orderRef)
      if (!order) {
        findings.push({
          category: 'grant',
          code: 'orphan_grant',
          ...locator,
          order_id: orderRef,
          expected: 'paid_order',
          actual: 'missing_order',
        })
        continue
      }
      if (order.status !== 'paid') {
        findings.push({
          category: 'grant',
          code: 'order_grant_unexpected',
          ...locator,
          order_id: order.id,
          expected: 'none',
          actual: order.status,
        })
        continue
      }
      const orderPlan = plan.safeParse(order.snapshot)
      if (orderPlan.success && orderPlan.data.kind !== 'space_addon') {
        findings.push({
          category: 'grant',
          code: 'order_grant_unexpected',
          ...locator,
          order_id: order.id,
          expected: orderPlan.data.kind,
          actual: 'space_addon',
        })
        continue
      }
      if (addon.account_id !== order.account_id) {
        findings.push({
          category: 'grant',
          code: 'grant_account_mismatch',
          ...locator,
          order_id: order.id,
          expected: order.account_id,
          actual: addon.account_id,
        })
        continue
      }
      const seen = (seenOwnerAddons.get(order.id) ?? 0) + 1
      seenOwnerAddons.set(order.id, seen)
      const ownerAddons = (addonsByOrderId.get(order.id) ?? []).filter(row => row.account_id === order.account_id)
      if (seen > 1) {
        findings.push({
          category: 'grant',
          code: 'grant_duplicate',
          ...locator,
          order_id: order.id,
          expected: '1',
          actual: String(ownerAddons.length),
        })
      } else if (orderPlan.success && orderPlan.data.kind === 'space_addon') {
        const grantedAddon = plan.safeParse(addon.snapshot)
        if (!grantedAddon.success || JSON.stringify(grantedAddon.data) !== JSON.stringify(orderPlan.data)) {
          findings.push({
            category: 'grant',
            code: 'grant_amount_mismatch',
            ...locator,
            order_id: order.id,
            expected: orderPlan.data.space_quota_bytes,
            actual: 'snapshot_mismatch',
          })
        }
      }
    } else {
      const grantedAddon = plan.safeParse(addon.snapshot)
      if (!grantedAddon.success || grantedAddon.data.kind !== 'space_addon') {
        findings.push({
          category: 'grant',
          code: 'grant_amount_mismatch',
          ...locator,
          expected: 'valid_space_addon_snapshot',
          actual: 'invalid_snapshot',
        })
      }
    }
  }

  // 4. Verify every top-up and monthly grant ledger transaction individually (ownership, amount, timing, count).
  const seenOwnerTopUps = new Map<string, number>()
  const seenOwnerMonthly = new Map<string, number>()
  for (const tx of snapshot.grantTransactions) {
    if (tx.ref_kind === 'top_up') {
      const order = findTopUpOrder(tx.ref_id)
      const payment = paymentByOrderId.get(tx.ref_id)
      const locator = {
        ...(payment !== undefined && { trade_no: payment.trade_no, payment_id: payment.id }),
        order_id: tx.ref_id,
        account_id: tx.account_id,
        transaction_id: tx.id,
      }
      if (!order) {
        findings.push({
          category: 'grant',
          code: 'orphan_grant',
          ...locator,
          expected: 'paid_top_up',
          actual: tx.delta,
        })
        continue
      }
      if (order.status !== 'paid') {
        findings.push({
          category: 'grant',
          code: 'order_grant_unexpected',
          ...locator,
          expected: 'none',
          actual: order.status,
        })
        continue
      }
      if (tx.account_id !== order.account_id) {
        findings.push({
          category: 'grant',
          code: 'grant_account_mismatch',
          ...locator,
          expected: order.account_id,
          actual: tx.account_id,
        })
        continue
      }
      const seen = (seenOwnerTopUps.get(order.id) ?? 0) + 1
      seenOwnerTopUps.set(order.id, seen)
      const ownerTxs = (topUpGrantsByOrderId.get(order.id) ?? []).filter(row => row.account_id === order.account_id)
      const parsedOrder = plan.safeParse(order.snapshot)
      if (parsedOrder.success && parsedOrder.data.kind === 'credit_top_up' && tx.delta !== parsedOrder.data.credits) {
        findings.push({
          category: 'grant',
          code: 'grant_amount_mismatch',
          ...locator,
          expected: parsedOrder.data.credits,
          actual: tx.delta,
        })
      }
      if (seen > 1) {
        findings.push({
          category: 'grant',
          code: 'grant_duplicate',
          ...locator,
          expected: '1',
          actual: String(ownerTxs.length),
        })
      }
      continue
    }

    if (tx.ref_kind === 'monthly') {
      const period = snapshot.periods.get(tx.ref_id)
      const orderRef = period ? (period.source === 'order' ? period.source_id : period.order_id) : null
      const payment = orderRef ? paymentByOrderId.get(orderRef) : undefined
      const locator = {
        ...(payment !== undefined && { trade_no: payment.trade_no, payment_id: payment.id }),
        ...(orderRef !== null && { order_id: orderRef }),
        account_id: tx.account_id,
        period_id: tx.ref_id,
        transaction_id: tx.id,
        month_index: tx.month_index,
      }
      if (!period) {
        findings.push({
          category: 'grant',
          code: 'orphan_grant',
          ...locator,
          expected: 'membership_period',
          actual: tx.delta,
        })
        continue
      }
      if (tx.account_id !== period.account_id) {
        findings.push({
          category: 'grant',
          code: 'grant_account_mismatch',
          ...locator,
          expected: period.account_id,
          actual: tx.account_id,
        })
      }
      const parsed = plan.safeParse(period.snapshot)
      if (!parsed.success || parsed.data.kind !== 'membership') continue
      const monthlyCredits = parsed.data.quotas.monthly_credits
      const dueAt = periodGrantAt(new Date(period.starts_at), parsed.data.period_months, tx.month_index)
      const endsAt = new Date(period.ends_at)
      const occurredAt = new Date(tx.occurred_at)
      if (
        !dueAt
        || dueAt.getTime() >= endsAt.getTime()
        || BigInt(monthlyCredits) <= 0n
        || dueAt.getTime() > snapshot.cutoff.getTime()
        || occurredAt.getTime() < dueAt.getTime()
      ) {
        findings.push({
          category: 'grant',
          code: 'monthly_grant_unexpected',
          ...locator,
          expected: 'not_due',
          actual: tx.delta,
        })
        continue
      }
      if (tx.account_id !== period.account_id) continue
      const key = `${period.id}:${tx.month_index}`
      const seen = (seenOwnerMonthly.get(key) ?? 0) + 1
      seenOwnerMonthly.set(key, seen)
      const ownerTxs = (monthlyGrantsByKey.get(key) ?? []).filter(row => row.account_id === period.account_id)
      if (tx.delta !== monthlyCredits) {
        findings.push({
          category: 'grant',
          code: 'grant_amount_mismatch',
          ...locator,
          expected: monthlyCredits,
          actual: tx.delta,
        })
      }
      if (seen > 1) {
        findings.push({
          category: 'grant',
          code: 'grant_duplicate',
          ...locator,
          expected: '1',
          actual: String(ownerTxs.length),
        })
      }
    }
  }

  return findings
}

function checkPaidOrderGrantPresence(
  findings: ReconciliationFinding[],
  locator: { trade_no?: string; payment_id?: string; order_id: string; account_id: string },
  order: OrderRow,
  product: Plan,
  maps: {
    periodsByOrderId: ReadonlyMap<string, readonly PeriodRow[]>
    addonsByOrderId: ReadonlyMap<string, readonly AddonRow[]>
    topUpGrantsByOrderId: ReadonlyMap<string, readonly GrantTxRow[]>
  },
): void {
  if (product.kind === 'membership') {
    const ownerPeriods = (maps.periodsByOrderId.get(order.id) ?? []).filter(row => row.account_id === order.account_id)
    if (!ownerPeriods.length) {
      findings.push({
        category: 'grant',
        code: 'order_grant_missing',
        ...locator,
        expected: 'membership_period',
        actual: 'missing',
      })
    }
    return
  }

  if (product.kind === 'space_addon') {
    const ownerAddons = (maps.addonsByOrderId.get(order.id) ?? []).filter(row => row.account_id === order.account_id)
    if (!ownerAddons.length) {
      findings.push({
        category: 'grant',
        code: 'order_grant_missing',
        ...locator,
        expected: 'space_addon',
        actual: 'missing',
      })
    }
    return
  }

  const ownerTxs = (maps.topUpGrantsByOrderId.get(order.id) ?? []).filter(row => row.account_id === order.account_id)
  if (!ownerTxs.length) {
    findings.push({
      category: 'grant',
      code: 'order_grant_missing',
      ...locator,
      expected: product.credits,
      actual: 'missing',
    })
  }
}

/** 15 seconds, doubling up to 5 minutes. */
function backoffSeconds(attempts: number): number {
  return Math.min(MAX_BACKOFF_SECONDS, 15 * 2 ** Math.min(attempts - 1, 5))
}

function errorCode(error: unknown): string {
  if (error instanceof PaymentGatewayError) return error.code
  if (error instanceof OpsError) return error.code
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  return typeof code === 'string' && code.startsWith('HUA_') ? code : 'HUA_API_INTERNAL'
}
