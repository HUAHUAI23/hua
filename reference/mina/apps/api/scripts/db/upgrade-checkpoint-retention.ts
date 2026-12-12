import postgres from 'postgres'
import { upgradeCheckpointRetention } from '../../src/db/upgrade-checkpoint-retention'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeCheckpointRetention(client)
  console.log('Checkpoint recovery topology upgraded. No history expired.')
} finally { await client.end({ timeout: 1 }) }
