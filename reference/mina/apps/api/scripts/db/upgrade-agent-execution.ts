import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeAgentExecution } from '../../src/db/upgrade-agent-execution'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeAgentExecution(client)
  console.log('Agent execution tables are ready.')
} finally { await client.end({ timeout: 1 }) }
