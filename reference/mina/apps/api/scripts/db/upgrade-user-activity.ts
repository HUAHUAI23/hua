import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeUserActivity } from '../../src/db/upgrade-user-activity'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeUserActivity(client)
  console.log('User activity visit table is ready.')
} finally { await client.end({ timeout: 1 }) }
