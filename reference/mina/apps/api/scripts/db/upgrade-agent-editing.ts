import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeAgentEditing } from '../../src/db/upgrade-agent-editing'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false, connect_timeout: 10 })
const deadline = setTimeout(() => { void client.end({ timeout: 1 }) }, 60_000)
deadline.unref()
try {
  await upgradeAgentEditing(client)
  console.log('Agent editing settings, media viewing cache and preview queue are ready. Existing sessions and media preserved.')
} finally { clearTimeout(deadline); await client.end({ timeout: 1 }) }
