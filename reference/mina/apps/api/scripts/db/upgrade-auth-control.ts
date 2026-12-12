import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeAuthControl } from '../../src/db/upgrade-auth-control'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeAuthControl(client)
  console.log('Authentication administration schema upgraded. Existing data preserved.')
} finally { await client.end({ timeout: 1 }) }
