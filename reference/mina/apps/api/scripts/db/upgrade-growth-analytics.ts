import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeGrowthAnalytics } from '../../src/db/upgrade-growth-analytics'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeGrowthAnalytics(client)
  console.log('Growth analytics indexes are ready.')
} finally { await client.end({ timeout: 1 }) }
