import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeMediaReviewDiagnostics } from '../../src/db/upgrade-media-review-diagnostics'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeMediaReviewDiagnostics(client)
  console.log('Media review binding diagnostics column is ready.')
} finally { await client.end({ timeout: 1 }) }
