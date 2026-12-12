import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeScriptEpisodeSerial } from '../../src/db/upgrade-script-episode-serial'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false, connect_timeout: 10 })
const deadline = setTimeout(() => { void client.end({ timeout: 1 }) }, 60_000)
deadline.unref()
try {
  await upgradeScriptEpisodeSerial(client)
  console.log('Auto-write state and review marks are ready. Existing stages and manuscripts preserved.')
} finally { clearTimeout(deadline); await client.end({ timeout: 1 }) }
