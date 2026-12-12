import postgres from 'postgres'
import { upgradeRuntimeRetention } from '../../src/db/upgrade-runtime-retention'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeRuntimeRetention(client)
  console.log('Runtime retention structures added. No cleanup enabled or data expired.')
} finally { await client.end({ timeout: 1 }) }
