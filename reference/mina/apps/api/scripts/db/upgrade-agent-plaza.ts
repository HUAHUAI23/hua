import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeAgentPlaza } from '../../src/db/upgrade-agent-plaza'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeAgentPlaza(client)
  console.log('Agent sessions and compositions structure is ready.')
} finally { await client.end({ timeout: 1 }) }
