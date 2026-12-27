/**
 * Operator commands, run on the server itself. Single writes and configuration batches share
 * the private admin writers and audit trail. No admin port is exposed.
 */
import { readFile } from 'node:fs/promises'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { loadOpsDatabaseUrl, loadWorkerConfig } from '../config.ts'
import { createDatabase, type CloudDatabase } from '../db/client.ts'
import { putProduct } from '../growth/products.ts'
import { createAdminApp } from '../ops/admin.ts'
import { createPayments } from '../orders/payments.ts'
import { stores } from '../orders/subjects.ts'
import type { PaymentSubject } from '../payments/checkout.ts'
import { putPricingRule } from '../pricing/admin.ts'
import { runConfiguration } from './configuration.ts'

const usage = `Usage:
  db:ops config show
  db:ops config <check|apply> <config.json> [keys.json|-]
  db:ops status
  db:ops put <payment-methods | products | pricing-rules>/<id> <body.json>
  db:ops sync <payment_id>`
/** Recorded as the actor of every audit entry written from this command. */
const LOCAL_OPERATOR = '00000000-0000-4000-8000-000000000000'

/** Parser messages quote their input, which here holds private keys. */
async function readJson(path: string): Promise<unknown> {
  const text = await readFile(path, 'utf8')
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new Error('Not a JSON file: ' + path)
  }
}

/** Provider credentials by `key_ref`, needed only while a channel is being enabled. */
async function loadCredentials(path: string | undefined) {
  if (!path) return new Map<string, object>()
  const value = await readJson(path)
  const entries = value && typeof value === 'object' && !Array.isArray(value) ? Object.entries(value) : []
  return new Map(entries.filter((entry): entry is [string, object] => typeof entry[1] === 'object' && entry[1] !== null))
}

async function status(db: CloudDatabase) {
  console.info('Payment channels')
  console.table([...await db.execute(sql`
    SELECT DISTINCT ON (method_key) method_key AS id, provider, version::text, enabled, merchant_id
    FROM payments.payment_methods ORDER BY method_key, payment_methods.version DESC`)])
  console.info('Unresolved payments by provider')
  console.table([...await db.execute(sql`
    SELECT channels.provider,
           count(p.id) FILTER (WHERE p.status IN ('creating', 'pending'))::text AS unresolved,
           to_char(max(greatest(p.created_at, p.updated_at, p.paid_at, p.closed_at)) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS last_activity_date
    FROM (SELECT DISTINCT provider FROM payments.payment_methods) channels
    LEFT JOIN payments.payments p ON p.provider = channels.provider
    GROUP BY channels.provider ORDER BY channels.provider`)])
  console.info('Products')
  console.table([...await db.execute(sql`
    SELECT DISTINCT ON (setting_key) substr(setting_key, 10) AS id, version::text, value->>'enabled' AS enabled
    FROM ops.platform_settings WHERE starts_with(setting_key, 'products/')
    ORDER BY setting_key, platform_settings.version DESC`)])
  const payments = await db.execute<{
    payment_id: string; account_id: string; subject_type: PaymentSubject; order_id: string; trade_no: string
    provider: string; amount_minor: string; payment: string; notified: boolean; settled_by: string | null
    last_error_code: string | null; created_at: Date | string
  }>(sql`
    SELECT p.id AS payment_id, p.account_id, p.subject_type, p.subject_id AS order_id, p.trade_no, p.provider,
           p.amount_minor::text, p.status AS payment, p.last_error_code, p.created_at,
           EXISTS (SELECT 1 FROM payments.payment_events WHERE payment_id = p.id AND kind = 'notified') AS notified,
           (SELECT source FROM payments.payment_events WHERE payment_id = p.id AND kind = 'succeeded' LIMIT 1) AS settled_by
    FROM payments.payments p ORDER BY p.created_at DESC, p.id DESC LIMIT 10`)
  const rows = []
  for (const { account_id, subject_type, created_at, ...payment } of payments) {
    const order = await stores[subject_type].find(db, account_id, payment.order_id)
    rows.push({ created_at: new Date(created_at).toISOString(), ...payment, order: order?.status, grant: order?.grantStatus })
  }
  console.info('Latest payments')
  console.table(rows)
  console.info('Daily reconciliation')
  console.table([...await db.execute(sql`
    SELECT report_date::text, status, attempts, last_error_code
    FROM ops.reconciliation_days ORDER BY report_date DESC LIMIT 10`)])
}

const [command, target, file] = process.argv.slice(2)
const database = createDatabase(loadOpsDatabaseUrl())
try {
  if (command === 'config') {
    await runConfiguration(database.db, LOCAL_OPERATOR, process.argv.slice(3))
  } else if (command === 'status' && !target) {
    await status(database.db)
  } else {
    let request: { method: string; path: string; body?: string }
    if (command === 'put' && target && file) {
      request = { method: 'PUT', path: target, body: JSON.stringify(await readJson(file)) }
    } else if (command === 'sync' && target && !file) {
      request = { method: 'POST', path: `payments/${target}/sync` }
    } else {
      throw new Error(usage)
    }
    const config = loadWorkerConfig()
    const credentials = await loadCredentials(process.env.HUA_CLOUD_PAYMENT_CREDENTIALS_FILE)
    const { methods, settlement } = createPayments(database.db, config, undefined, credentials)
    const admin = createAdminApp(database.db, async () => ({ id: LOCAL_OPERATOR, role: 'operator' }), {
      putProduct, putPricingRule, putPaymentMethod: methods.put, syncPayment: settlement.syncPayment,
    })
    const response = await admin.request('/v1/admin/' + request.path, {
      method: request.method,
      headers: { Authorization: 'Bearer local', 'Content-Type': 'application/json', 'Idempotency-Key': uuidv7() },
      ...(request.body && { body: request.body }),
    }, { internal: true })
    console.info(response.status, await response.text())
    if (!response.ok) process.exitCode = 1
  }
} finally {
  await database.close()
}
