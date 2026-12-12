import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeWorkflowCapabilities } from '../../src/db/upgrade-workflow-capabilities'

// Removing old scripts cannot be undone: it runs only when asked for by name.
const purgeScripts = process.argv.includes('--purge-scripts')
const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeWorkflowCapabilities(client, { purgeScripts })
  console.log(`Workflow capabilities applied${purgeScripts ? '; scripts written against the old workflow were removed' : ''}.`)
} finally { await client.end({ timeout: 1 }) }
