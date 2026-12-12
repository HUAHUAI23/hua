import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeQualityReviewSwitch } from '../../src/db/upgrade-quality-review-switch'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeQualityReviewSwitch(client)
  console.log('Quality review switch column is ready.')
} finally { await client.end({ timeout: 1 }) }
