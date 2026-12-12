import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeAiReliability } from '../../src/db/upgrade-ai-reliability'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeAiReliability(client)
  console.log('AI diagnostics, response checkpoints and provider admission leases are ready. Existing content and usage records preserved.')
} finally { await client.end({ timeout: 1 }) }
