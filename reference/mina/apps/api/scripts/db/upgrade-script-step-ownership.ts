import postgres from 'postgres'
import { upgradeScriptStepOwnership } from '../../src/db/upgrade-script-step-ownership'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeScriptStepOwnership(client)
  console.log('Script step ownership upgraded. Manuscripts and history preserved.')
} finally { await client.end({ timeout: 1 }) }
