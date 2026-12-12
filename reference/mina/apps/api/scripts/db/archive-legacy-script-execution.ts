import '../../src/config/load-env'
import postgres from 'postgres'
import { getDatabaseUrl } from '../../src/db/admin'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { archiveLegacyScriptExecution } from '../../src/db/archive-legacy-script-execution'

const client = postgres(normalizePostgresUrl(getDatabaseUrl()), { max: 1, prepare: false, onnotice: () => {} })
try {
  const execute = process.argv.includes('--execute')
  const result = await archiveLegacyScriptExecution(client, execute)
  console.info(JSON.stringify({ mode: execute ? 'archived_and_reset' : 'preview', ...result }))
} finally { await client.end({ timeout: 1 }) }
