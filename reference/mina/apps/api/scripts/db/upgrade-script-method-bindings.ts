import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeScriptMethodBindings } from '../../src/db/upgrade-script-method-bindings'

const execute = process.argv.includes('--execute')
const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  const result = await upgradeScriptMethodBindings(client, { dryRun: !execute })
  console.log(JSON.stringify(result))
  if (!execute) console.log('Dry run only. Re-run with --execute after reviewing the candidate count.')
} finally {
  await client.end({ timeout: 1 })
}
