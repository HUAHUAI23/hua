import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeCreativeMarket } from '../../src/db/upgrade-creative-market'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeCreativeMarket(client)
  console.log('Creative market structure is ready.')
} finally { await client.end({ timeout: 1 }) }
