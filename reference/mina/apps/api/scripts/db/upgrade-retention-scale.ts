import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeRetentionScale } from '../../src/db/upgrade-retention-scale'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false, onnotice: () => {} })
try {
  await upgradeRetentionScale(client, message => console.log(message))
  console.log('Retention scaling is ready.')
} finally { await client.end({ timeout: 1 }) }
