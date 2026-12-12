import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeStyleLibrary } from '../../src/db/upgrade-style-library'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeStyleLibrary(client)
  console.log('Style library schema upgraded.')
} finally { await client.end({ timeout: 1 }) }
