/**
 * Runs the worker's daily reconciliation task over the smoke test's data and fails on any finding.
 * Preload `fetch.ts`, because paid trades are queried at the simulated provider.
 */
import assert from 'node:assert/strict'
import { sql } from 'drizzle-orm'
import { loadWorkerConfig } from '../../api/src/config.ts'
import { createDatabase } from '../../api/src/db/client.ts'
import { createAlertChannel, createOperatorAlerts, type ReconciliationSummary } from '../../api/src/ops/alerts.ts'
import { createMethodTradeQuery, DailyReconciliation } from '../../api/src/ops/reconciliation.ts'
import { createPayments } from '../../api/src/orders/payments.ts'
import { auditGateway } from '../src/billing/audit.ts'

const config = loadWorkerConfig()
const { db, close } = createDatabase(config.databaseUrl)
const alerts = createOperatorAlerts(createAlertChannel(config.alerts))
const { methods } = createPayments(db, config, { alert: alerts.payment })
const reconciliation = new DailyReconciliation(db, {
  auditGateway,
  maxAttempts: 1, queryTrade: createMethodTradeQuery(db, methods), alerts,
})

try {
  // A day is due after 00:20 UTC of the next one, so the task is told that this time has come.
  const due = new Date()
  due.setUTCHours(24, 21, 0, 0)
  while (await reconciliation.advance(due)) continue

  const days = await db.execute<{ date: string; status: string; error: string | null; summary: ReconciliationSummary | null; findings: unknown }>(sql`
    SELECT d.report_date::text AS date, d.status, d.last_error_code AS error, r.summary, r.findings
    FROM ops.reconciliation_days d LEFT JOIN ops.reconciliation_runs r ON r.id = d.last_run_id
    ORDER BY d.report_date`)
  for (const day of days) assert.equal(day.status, 'clean', JSON.stringify(day))
  const total = (field: keyof ReconciliationSummary) => days.reduce((sum, day) => sum + (day.summary?.[field] ?? 0), 0)
  assert.ok(total('payments_checked') && total('orders_checked') && total('grants_checked') && total('accounts_checked'),
    'Reconciliation checked no data: ' + JSON.stringify(days))
  console.info(`ok  daily reconciliation is clean  payments ${total('payments_checked')}, orders ${total('orders_checked')}, `
    + `grants ${total('grants_checked')}, accounts ${total('accounts_checked')}`)
} finally {
  await close()
}
