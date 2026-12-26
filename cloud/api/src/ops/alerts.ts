import type { OverdueHold, ReviewReason } from '../billing/patrol.ts'
import type { FailedWork } from '../growth/schedule.ts'

export type ReconciliationCategory = 'payment' | 'grant' | 'ledger'

export type ReconciliationFindingCode =
  | 'provider_paid_unsettled'
  | 'provider_paid_mismatch'
  | 'provider_state_mismatch'
  | 'provider_amount_mismatch'
  | 'payment_event_mismatch'
  | 'payment_open_expired'
  | 'payment_order_mismatch'
  | 'missing_order'
  | 'missing_payment'
  | 'order_grant_missing'
  | 'order_grant_status_mismatch'
  | 'order_grant_unexpected'
  | 'grant_account_mismatch'
  | 'grant_duplicate'
  | 'grant_amount_mismatch'
  | 'monthly_grant_missing'
  | 'monthly_grant_unexpected'
  | 'orphan_grant'
  | 'balance_mismatch'
  | 'missing_balance_row'
  | 'hold_exceeds_balance'
  | 'hold_settlement_mismatch'
  | 'quota_usage_mismatch'
  | 'gateway_orphan_hold'
  | 'gateway_missing_hold'
  | 'gateway_duplicate_settlement'
  | 'gateway_missing_settlement'
  | 'gateway_outcome_mismatch'
  | 'gateway_unverified'
  | 'gateway_overdue'
  | 'gateway_long_hold'

/** Desensitized locator for a single payment, grant, or ledger discrepancy. */
export interface ReconciliationFinding {
  readonly category: ReconciliationCategory
  readonly code: ReconciliationFindingCode
  readonly trade_no?: string
  readonly payment_id?: string
  readonly order_id?: string
  readonly account_id?: string
  readonly period_id?: string
  readonly addon_id?: string
  readonly hold_id?: string
  readonly call_kind?: 'llm' | 'media'
  readonly call_id?: string
  readonly transaction_id?: string
  readonly month_index?: number
  readonly month_start?: string
  readonly expected?: string
  readonly actual?: string
}

/** Aggregate counts recorded with each daily reconciliation audit run. */
export interface ReconciliationSummary {
  readonly payments_checked: number
  readonly orders_checked: number
  readonly grants_checked: number
  readonly accounts_checked: number
  readonly payment_discrepancies: number
  readonly grant_discrepancies: number
  readonly ledger_discrepancies: number
}

/** Desensitized operator alert payload. Receivers deduplicate by `dedupe_key`. */
export type OperatorAlert =
  | {
    readonly kind: 'payment'
    readonly dedupe_key: string
    readonly occurred_at: string
    readonly payment_id: string
    readonly code: string
  }
  | {
    readonly kind: 'growth'
    readonly dedupe_key: string
    readonly occurred_at: string
    readonly account_id: string
    readonly period_id?: string
    readonly code: string
  }
  | {
    readonly kind: 'hold'
    readonly dedupe_key: string
    readonly occurred_at: string
    readonly hold_id: string
    readonly account_id: string
    readonly call_kind: 'llm' | 'media'
    readonly call_id: string
    readonly reason: ReviewReason
  }
  | {
    readonly kind: 'cleanup'
    readonly dedupe_key: string
    readonly occurred_at: string
    readonly object_id: string
    readonly account_id: string
    readonly code: 'HUA_GW_CLEANUP_FAILED'
  }
  | {
    readonly kind: 'domain_event'
    readonly dedupe_key: string
    readonly occurred_at: string
    readonly event_id: string
    readonly code: string
  }
  | {
    readonly kind: 'reconciliation'
    readonly dedupe_key: string
    readonly occurred_at: string
    readonly run_id: string
    readonly report_date: string
    readonly code: 'HUA_RECONCILIATION_MISMATCH'
    readonly summary: ReconciliationSummary
    readonly findings: readonly ReconciliationFinding[]
  }
  | {
    readonly kind: 'reconciliation_failed'
    readonly dedupe_key: string
    readonly occurred_at: string
    readonly report_date: string
    readonly code: string
    readonly attempts: number
  }

/** Transport seam for operator alerts. Implementations must never log secrets or webhook credentials. */
export interface AlertChannel {
  send(alert: OperatorAlert): Promise<void>
}

export type AlertChannelConfig =
  | { readonly kind: 'log' }
  | { readonly kind: 'webhook'; readonly url: string; readonly bearerToken?: string }

const DEFAULT_TIMEOUT_MS = 10_000

/** Transport failure while delivering an operator alert. Never quotes response bodies or credentials. */
export class AlertDeliveryError extends Error {
  readonly code = 'HUA_ALERT_DELIVERY_FAILED'

  constructor(readonly status?: number, options?: ErrorOptions) {
    super(status === undefined ? 'Operator alert delivery failed' : `Operator alert webhook returned ${status}`, options)
    this.name = 'AlertDeliveryError'
  }
}

/** Validates that a webhook endpoint uses HTTPS, or HTTP on a loopback interface during local tests. */
export function assertAlertWebhookUrl(rawUrl: string): string {
  const url = new URL(rawUrl)
  const localHttp = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !localHttp) {
    throw new Error('HUA_CLOUD_ALERT_WEBHOOK_URL must use HTTPS except on loopback')
  }
  if (url.username || url.password) {
    throw new Error('HUA_CLOUD_ALERT_WEBHOOK_URL must not embed credentials')
  }
  return url.href
}

/** Writes structured alerts to standard error when no external delivery endpoint is configured. */
export class LogAlertChannel implements AlertChannel {
  async send(alert: OperatorAlert): Promise<void> {
    console.error('Operator alert', alert)
  }
}

export type AlertFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export interface WebhookAlertOptions {
  readonly url: string
  readonly bearerToken?: string
  readonly timeoutMs?: number
  readonly fetch?: AlertFetch
}

/** Posts JSON alerts with `Idempotency-Key` so webhook receivers can deduplicate retries. */
export class WebhookAlertChannel implements AlertChannel {
  readonly #url: string
  readonly #bearerToken: string | undefined
  readonly #timeoutMs: number
  readonly #fetch: AlertFetch

  constructor(options: WebhookAlertOptions) {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
      throw new RangeError('timeoutMs must be a positive safe integer')
    }
    this.#url = assertAlertWebhookUrl(options.url)
    this.#bearerToken = options.bearerToken
    this.#timeoutMs = timeoutMs
    this.#fetch = options.fetch ?? globalThis.fetch
  }

  async send(alert: OperatorAlert): Promise<void> {
    let response: Response
    try {
      response = await this.#fetch(this.#url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': alert.dedupe_key,
          ...(this.#bearerToken !== undefined && { Authorization: 'Bearer ' + this.#bearerToken }),
        },
        body: JSON.stringify(alert),
        signal: AbortSignal.timeout(this.#timeoutMs),
      })
    } catch {
      // Network errors may quote the webhook URL or headers.
      throw new AlertDeliveryError()
    }
    await response.body?.cancel().catch(() => {})
    if (!response.ok) throw new AlertDeliveryError(response.status)
  }
}

/**
 * Instantiates the configured operator alert delivery channel.
 * @param config Validated alert channel configuration.
 * @param options Optional webhook transport overrides for timeout or custom `fetch`.
 * @returns Concrete `AlertChannel`.
 */
export function createAlertChannel(
  config: AlertChannelConfig,
  options?: Pick<WebhookAlertOptions, 'timeoutMs' | 'fetch'>,
): AlertChannel {
  switch (config.kind) {
    case 'log':
      return new LogAlertChannel()
    case 'webhook':
      return new WebhookAlertChannel({
        url: config.url,
        ...(config.bearerToken !== undefined && { bearerToken: config.bearerToken }),
        ...options,
      })
    default:
      return config satisfies never
  }
}

export interface ReconciliationAlertInput {
  readonly runId: string
  readonly reportDate: string
  readonly summary: ReconciliationSummary
  readonly findings: readonly ReconciliationFinding[]
}

export interface OperatorAlerts {
  /** Contained alert for `PaymentChecks` and `PaymentSettlement` (rechecked by payment ID). */
  payment(paymentId: string, code: string): Promise<void>
  /** Contained alert for `GrowthSchedule` so one account's alert failure never blocks sibling accounts. */
  growth(work: FailedWork, code: string): Promise<void>
  /** Contained alert for `HoldPatrol` (rechecked while the hold stays in the review queue). */
  hold(hold: OverdueHold, reason: ReviewReason): Promise<void>
  /** Contained alert for `GatewayCleanup` (re-emitted while removal of the expired object keeps failing). */
  cleanup(objectId: string, accountId: string): Promise<void>
  /** Contained alert when a daily reconciliation pass repeatedly fails before completing. */
  reconciliationFailed(reportDate: string, code: string, attempts: number): Promise<void>
  /** Propagates transport errors so `createEventWorker` keeps `alert_pending` until acknowledged. */
  domainEvent(eventId: string): Promise<void>
  /** Propagates transport errors so `DailyReconciliation` keeps `alert_pending` until acknowledged. */
  reconciliation(input: ReconciliationAlertInput): Promise<void>
}

/**
 * Adapts an `AlertChannel` to each background task's failure contract.
 * @param channel Configured delivery channel.
 * @param clock Supplies the UTC timestamp attached to emitted alerts.
 * @returns Domain alert handlers.
 */
export function createOperatorAlerts(channel: AlertChannel, clock: () => Date = () => new Date()): OperatorAlerts {
  const alsoLog = !(channel instanceof LogAlertChannel)
  const now = () => clock().toISOString()

  async function sendContained(alert: OperatorAlert, label: string, context: Record<string, unknown>) {
    if (alsoLog) console.error(label, context)
    try {
      await channel.send(alert)
    } catch {
      // Transport errors must not abort sibling batch items; the next due pass re-emits the alert.
      console.error('Operator alert delivery failed', { kind: alert.kind, dedupeKey: alert.dedupe_key })
    }
  }

  return {
    payment: (paymentId, code) => sendContained(
      { kind: 'payment', dedupe_key: 'payment:' + paymentId, occurred_at: now(), payment_id: paymentId, code },
      'Payment needs an operator',
      { paymentId, code },
    ),

    growth: (work, code) => sendContained(
      {
        kind: 'growth',
        dedupe_key: work.periodId ? `growth:${work.accountId}:${work.periodId}` : `growth:${work.accountId}`,
        occurred_at: now(),
        account_id: work.accountId,
        ...(work.periodId !== undefined && { period_id: work.periodId }),
        code,
      },
      'Membership schedule needs an operator',
      { ...work, code },
    ),

    hold: (hold, reason) => sendContained(
      {
        kind: 'hold',
        dedupe_key: 'hold:' + hold.holdId,
        occurred_at: now(),
        hold_id: hold.holdId,
        account_id: hold.accountId,
        call_kind: hold.ref.kind,
        call_id: hold.ref.id,
        reason,
      },
      'Credit hold needs an operator',
      { ...hold, reason },
    ),

    cleanup: (objectId, accountId) => sendContained(
      {
        kind: 'cleanup',
        dedupe_key: 'cleanup:' + objectId,
        occurred_at: now(),
        object_id: objectId,
        account_id: accountId,
        code: 'HUA_GW_CLEANUP_FAILED',
      },
      'Temporary object removal needs an operator',
      { objectId, accountId },
    ),

    reconciliationFailed: (reportDate, code, attempts) => sendContained(
      {
        kind: 'reconciliation_failed',
        dedupe_key: 'reconciliation_failed:' + reportDate,
        occurred_at: now(),
        report_date: reportDate,
        code,
        attempts,
      },
      'Daily reconciliation needs an operator',
      { reportDate, code, attempts },
    ),

    async domainEvent(eventId) {
      if (alsoLog) console.error('Domain event delivery needs an operator', { eventId })
      await channel.send({
        kind: 'domain_event',
        dedupe_key: 'domain_event:' + eventId,
        occurred_at: now(),
        event_id: eventId,
        code: 'HUA_EVENT_DELIVERY_FAILED',
      })
    },

    async reconciliation({ runId, reportDate, summary, findings }) {
      if (alsoLog) console.error('Daily reconciliation found discrepancies', { runId, reportDate, summary })
      await channel.send({
        kind: 'reconciliation',
        dedupe_key: 'reconciliation:' + runId,
        occurred_at: now(),
        run_id: runId,
        report_date: reportDate,
        code: 'HUA_RECONCILIATION_MISMATCH',
        summary,
        findings,
      })
    },
  }
}
