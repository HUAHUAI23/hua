import { createDbClient } from '../src/db/client'
import { productionTiming } from '../src/app/agent-adapters/production-timing'
import { executionDiagnostics } from '../src/modules/agent-kernel/execution-diagnostics'

const [account, session, extra] = process.argv.slice(2)
if (!account || !session || extra) throw new Error('Expected an account id and session id.')
const db = createDbClient(undefined, 1)
try {
  const report = await executionDiagnostics(db, account, session, productionTiming)
  if (!report) throw new Error('No accessible session for this account.')
  console.log(JSON.stringify(report, null, 2))
} finally {
  await db.$client.end({ timeout: 1 })
}
