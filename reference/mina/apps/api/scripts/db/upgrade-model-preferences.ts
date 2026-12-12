import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeModelPreferences } from '../../src/db/upgrade-model-preferences'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeModelPreferences(client)
  console.log('Account and workspace language-model preferences are ready.')
} finally { await client.end({ timeout: 1 }) }
