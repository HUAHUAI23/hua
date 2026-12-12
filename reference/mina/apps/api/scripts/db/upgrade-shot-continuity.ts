import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeShotContinuity } from '../../src/db/upgrade-shot-continuity'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeShotContinuity(client)
  console.log('Shot continuity column is ready.')
} finally { await client.end({ timeout: 1 }) }
