/** Background process of the Cloud API. Any number of instances may run, and none holds state. */
import { loadWorkerConfig } from '../../api/src/config.ts'
import { createDatabase } from '../../api/src/db/client.ts'
import { createPayments } from '../../api/src/orders/payments.ts'
import { PaymentChecks } from '../../api/src/payments/checks.ts'

const IDLE_MS = 1000
/** About eight minutes of failures with the backoff in `PaymentChecks`. */
const MAX_ATTEMPTS = 6

const config = loadWorkerConfig()
const database = createDatabase(config.databaseUrl)
const { settlement } = createPayments(database.db, config.paymentKeys, config.publicBaseUrl)
const checks = new PaymentChecks(database.db, settlement, {
  maxAttempts: MAX_ATTEMPTS,
  async alert(paymentId, code) {
    console.error('Payment needs an operator', { paymentId, code })
  },
})

const stop = new AbortController()
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { stop.abort() })
const stopped = new Promise<void>(resolve => { stop.signal.addEventListener('abort', () => { resolve() }) })

console.info('Cloud worker started')
while (!stop.signal.aborted) {
  let claimed = 0
  try {
    claimed = await checks.advance()
  } catch {
    // The error may quote the connection. Every pass reads its work from the database again.
    console.error('Cloud worker could not reach the database')
  }
  if (!claimed) await Promise.race([Bun.sleep(IDLE_MS), stopped])
}
await database.close()
console.info('Cloud worker stopped')
