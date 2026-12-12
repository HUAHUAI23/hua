import postgres from 'postgres'
import { upgradeScriptDraftHistory } from '../../src/db/upgrade-script-draft-history'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeScriptDraftHistory(client)
  console.log('Script draft history upgraded. Existing documents and proposals preserved.')
} finally { await client.end({ timeout: 1 }) }
