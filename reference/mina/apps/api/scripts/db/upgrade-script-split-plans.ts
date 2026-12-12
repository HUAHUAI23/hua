import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeScriptSplitPlans } from '../../src/db/upgrade-script-split-plans'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeScriptSplitPlans(client)
  console.log('Script import provenance is ready. Existing drafts, episodes and canvases preserved.')
} finally { await client.end({ timeout: 1 }) }
