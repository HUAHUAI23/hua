import postgres from 'postgres'
import { upgradeCheckpointSummaries } from '../../src/db/upgrade-checkpoint-summaries'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeCheckpointSummaries(client)
  console.log('Checkpoint summaries upgraded. Recovery snapshots preserved.')
} finally { await client.end({ timeout: 1 }) }
