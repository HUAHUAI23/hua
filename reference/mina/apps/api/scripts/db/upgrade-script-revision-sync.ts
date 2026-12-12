import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { slimScriptStorage, upgradeScriptRevisionSync } from '../../src/db/upgrade-script-revision-sync'

// Structure always; `--slim` also rewrites stored copies into reference form (batched, resumable).
const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeScriptRevisionSync(client)
  console.log('Revision and sync structure is ready.')
  if (process.argv.includes('--slim')) {
    const touched = await slimScriptStorage(client, (table, rows) => console.log(`${table}: ${rows}`))
    console.log('Slimmed:', touched, '\nRun VACUUM FULL (or pg_repack) on these tables in a maintenance window to return disk space.')
  }
} finally { await client.end({ timeout: 1 }) }
