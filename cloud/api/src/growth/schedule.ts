/**
 * Posts monthly membership credits and announces membership and add-on starts and expiries as they
 * fall due. All state is in PostgreSQL, so any process can continue after a restart and post the
 * months that passed while none was running.
 */
import { sql, type SQL } from 'drizzle-orm'
import { BillingGrants, UnverifiedGrant } from '../billing/grant.ts'
import type { CloudDatabase } from '../db/client.ts'
import { enqueueEvent } from '../ops/events.ts'
import { periodGrantAt } from './entitlement.ts'
import { dueEntitlementAccounts, dueMembership, lockGrowthAccount, readClockTimestamp, syncEntitlements } from './periods.ts'

const BATCH_SIZE = 20

interface DueGrant extends Record<string, unknown> {
  id: string
  account_id: string
  granted_months: number
}

/** The account, and the membership period when a monthly grant failed. */
export interface FailedWork {
  accountId: string
  periodId?: string
}

interface Options {
  /** Failures before the work needs an operator. Retries continue afterwards. */
  maxAttempts: number
  /** Called again after every further failure, so deduplicate by account and period. */
  alert(work: FailedWork, code: string): Promise<void>
}

export class GrowthSchedule {
  constructor(private readonly db: CloudDatabase, private readonly options: Options) {
    if (!Number.isSafeInteger(options.maxAttempts) || options.maxAttempts < 1) {
      throw new RangeError('maxAttempts must be a positive safe integer')
    }
  }

  /**
   * Post one month for each of a batch of due periods, then announce a batch of due entitlement
   * changes. Instances may run it concurrently: each month is posted and each failure counted once.
   *
   * @param now Server timestamp that decides what is due (defaults to PostgreSQL `clock_timestamp()`).
   * @returns How much due work was found. Zero means none is left for now.
   */
  async advance(now?: Date) {
    const at = now ?? await readClockTimestamp(this.db)
    const grants = await this.db.execute<DueGrant>(sql`
      SELECT id, account_id, granted_months FROM growth.membership_periods
      WHERE grant_due_at <= ${at.toISOString()}
      ORDER BY grant_due_at, id LIMIT ${BATCH_SIZE}`)
    for (const due of grants) await this.#grant(due, at, now)
    const accounts = await dueEntitlementAccounts(this.db, BATCH_SIZE, at)
    for (const accountId of accounts) await this.#announce(accountId, at, now)
    return grants.length + accounts.length
  }

  async #grant(due: DueGrant, at: Date, now?: Date) {
    const billing = new BillingGrants({
      dueMembership: (tx, accountId, source) => dueMembership(tx, accountId, source, now),
      enqueueEvent,
    })
    try {
      await this.db.transaction(async tx => {
        // The same lock order as payment settlement: growth, then the billing account.
        await lockGrowthAccount(tx, due.account_id)
        const [period] = await tx.execute<{ starts_at: Date | string; ends_at: Date | string; period_months: number }>(sql`
          SELECT starts_at, ends_at, (snapshot->>'period_months')::int AS period_months FROM growth.membership_periods
          WHERE id = ${due.id} AND granted_months = ${due.granted_months} AND grant_due_at <= ${at.toISOString()}
          FOR UPDATE`)
        // Another instance has posted or postponed this month.
        if (!period) return
        const month = due.granted_months + 1
        await billing.grant(tx, due.account_id, { kind: 'monthly', periodId: due.id, month })
        const next = periodGrantAt(new Date(period.starts_at), period.period_months, month + 1)
        const scheduled = next && next < new Date(period.ends_at) ? next.toISOString() : null
        await tx.execute(sql`
          UPDATE growth.membership_periods
          SET granted_months = ${month}, grant_due_at = ${scheduled}, grant_attempts = 0, grant_error_code = NULL
          WHERE id = ${due.id}`)
      })
    } catch (error) {
      const code = errorCode(error)
      const [failed] = await this.db.execute<{ attempts: number }>(sql`
        UPDATE growth.membership_periods
        SET grant_attempts = grant_attempts + 1, grant_error_code = ${code},
            grant_due_at = ${retryAt(at, sql`grant_attempts`)}
        WHERE id = ${due.id} AND granted_months = ${due.granted_months} AND grant_due_at <= ${at.toISOString()}
        RETURNING grant_attempts AS attempts`)
      await this.#report({ accountId: due.account_id, periodId: due.id }, code, failed?.attempts)
    }
  }

  async #announce(accountId: string, at: Date, now?: Date) {
    try {
      await this.db.transaction(tx => syncEntitlements(tx, accountId, now))
    } catch (error) {
      const code = errorCode(error)
      const [failed] = await this.db.execute<{ attempts: number }>(sql`
        UPDATE growth.entitlement_states
        SET sync_attempts = sync_attempts + 1, sync_error_code = ${code},
            sync_retry_at = ${retryAt(at, sql`sync_attempts`)}
        WHERE account_id = ${accountId} AND next_change_at <= ${at.toISOString()}
          AND (sync_retry_at IS NULL OR sync_retry_at <= ${at.toISOString()})
        RETURNING sync_attempts AS attempts`)
      await this.#report({ accountId }, code, failed?.attempts)
    }
  }

  async #report(work: FailedWork, code: string, attempts = 0) {
    console.error('Growth schedule failed', { ...work, code })
    if (attempts >= this.options.maxAttempts) await this.options.alert(work, code)
  }
}

/** 15 seconds after `at`, doubling with each earlier failure up to 5 minutes. */
function retryAt(at: Date, failures: SQL) {
  return sql`${at.toISOString()}::timestamptz + least(300, 15 * power(2, least(${failures}, 5))) * interval '1 second'`
}

/** Database errors may quote row values, so only the ledger's refusal is named. */
function errorCode(error: unknown) {
  return error instanceof UnverifiedGrant ? error.code : 'HUA_API_INTERNAL'
}
