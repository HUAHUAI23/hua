import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeThemePreference } from '../../src/db/upgrade-theme-preference'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeThemePreference(client)
  console.log('Theme preference column is ready.')
} finally { await client.end({ timeout: 1 }) }
